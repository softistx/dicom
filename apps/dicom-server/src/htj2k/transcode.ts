import { createLogger } from '@softistx/telemetry';
import type { Metrics } from '../metrics';
import { type OrthancClient, OrthancError } from '../orthanc';
import { ENCODER_ID, EncodeError, type Encoder } from './encoder';
import { fitsBitDepth, planInstance, type Tags } from './geometry';
import {
	frameKey,
	type Manifest,
	type ObjectStore,
	readManifest,
	writeManifest,
} from './store';

const log = createLogger('dicom-server.htj2k');

export interface TranscoderOptions {
	readonly orthanc: Pick<OrthancClient, 'lookup' | 'getJson' | 'stream'>;
	readonly store: ObjectStore;
	readonly encoder: Encoder;
	readonly metrics?: Pick<Metrics, 'count'>;
	/** Frames of one instance encoded at once (the encoder's own limit still applies). */
	readonly concurrency: number;
	readonly now?: () => Date;
}

export type TranscodeResult =
	| { readonly status: 'gone' }
	/** More than one study holds the UID (`study.ambiguous`): nothing is transcoded, a retry changes nothing. */
	| { readonly status: 'ambiguous'; readonly code: 'study.ambiguous' }
	| { readonly status: 'unchanged' }
	| {
			readonly status: 'done';
			readonly instances: number;
			readonly skipped: number;
	  };

export interface Transcoder {
	/**
	 * Transcodes every instance of a study that is not done yet. Safe to run
	 * twice and to resume: finished instances (and frames) are kept, and the
	 * manifest is written only once the whole study has been handled.
	 */
	transcodeStudy(
		studyInstanceUid: string,
		options?: { signal?: AbortSignal },
	): Promise<TranscodeResult>;
}

interface SeriesView {
	// biome-ignore lint/style/useNamingConvention: Orthanc's JSON
	MainDicomTags?: { SeriesInstanceUID?: string };
	// biome-ignore lint/style/useNamingConvention: Orthanc's JSON
	Instances?: string[];
}

const SAFE_ID = /^[0-9a-f-]{20,64}$/;
const UID = /^[0-9]+(\.[0-9]+)*$/;

async function readText(response: Response): Promise<string> {
	return (await response.text()).replaceAll('\0', '').trim();
}

export function createTranscoder(options: TranscoderOptions): Transcoder {
	const { orthanc, store, encoder, metrics } = options;
	const now = options.now ?? (() => new Date());

	async function transferSyntaxOf(orthancId: string): Promise<string> {
		const response = await orthanc.stream(
			`/instances/${orthancId}/metadata/TransferSyntax`,
		);
		if (response.status !== 200) {
			await response.body?.cancel().catch(() => undefined);
			return '';
		}
		return readText(response);
	}

	async function rawFrame(
		orthancId: string,
		frame: number,
	): Promise<Uint8Array | undefined> {
		// Orthanc counts frames from 0.
		const response = await orthanc.stream(
			`/instances/${orthancId}/frames/${frame - 1}/raw`,
		);
		if (response.status !== 200) {
			await response.body?.cancel().catch(() => undefined);
			if (response.status === 404 || response.status === 400) return undefined;
			// Orthanc is struggling: retry the job rather than skip the instance for good.
			throw new Error(`Orthanc answered ${response.status} for a frame.`);
		}
		return new Uint8Array(await response.arrayBuffer());
	}

	/** Encodes one frame unless its codestream is already stored; false when the frame cannot be encoded. */
	async function transcodeFrame(
		ctx: {
			study: string;
			series: string;
			sop: string;
			orthancId: string;
			signal: AbortSignal | undefined;
		},
		plan: Extract<ReturnType<typeof planInstance>, { ok: true }>,
		frame: number,
	): Promise<boolean> {
		const key = frameKey(ctx.study, ctx.series, ctx.sop, frame);
		if (await store.exists(key)) {
			metrics?.count('dicom_htj2k_frames_total', { result: 'reused' });
			return true;
		}
		const pixels = await rawFrame(ctx.orthancId, frame);
		if (!pixels || !fitsBitDepth(pixels, plan.geometry)) {
			metrics?.count('dicom_htj2k_frames_total', { result: 'failed' });
			return false;
		}
		try {
			const codestream = await encoder.encode(pixels, plan.geometry, {
				...(ctx.signal ? { signal: ctx.signal } : {}),
			});
			await store.put(key, codestream, { type: 'image/jphc' });
			metrics?.count('dicom_htj2k_frames_total', { result: 'encoded' });
			return true;
		} catch (error) {
			if (error instanceof EncodeError && error.code === 'failed') {
				// The pixels cannot be encoded: this instance stays as stored.
				log.warn('frame not encoded', {
					study: ctx.study,
					instance: ctx.sop,
					frame,
					reason: error.code,
					detail: error.message,
				});
				metrics?.count('dicom_htj2k_frames_total', { result: 'failed' });
				return false;
			}
			throw error;
		}
	}

	async function run(
		studyInstanceUid: string,
		signal: AbortSignal | undefined,
	): Promise<TranscodeResult> {
		const hits = await orthanc.lookup(studyInstanceUid);
		const studies = hits.filter((entry) => entry.Type === 'Study');
		if (studies.length > 1) {
			log.warn('study not transcoded, its UID is held by several studies', {
				study: studyInstanceUid,
			});
			return { status: 'ambiguous', code: 'study.ambiguous' };
		}
		const hit = studies[0];
		if (!hit || !SAFE_ID.test(hit.ID)) return { status: 'gone' };
		const series = await orthanc.getJson<SeriesView[]>(
			`/studies/${hit.ID}/series?expand`,
		);
		const previous = await readManifest(store, studyInstanceUid);
		const instances: Manifest['instances'] = {};
		const skipped: Manifest['skipped'] = {};
		let seen = 0;
		let changed = false;

		for (const one of series) {
			const seriesUid = one.MainDicomTags?.SeriesInstanceUID;
			if (!seriesUid || !UID.test(seriesUid)) continue;
			for (const orthancId of one.Instances ?? []) {
				signal?.throwIfAborted();
				if (!SAFE_ID.test(orthancId)) continue;
				seen += 1;
				const tags = await orthanc.getJson<Tags>(
					`/instances/${orthancId}/simplified-tags`,
				);
				const sop = String(tags.SOPInstanceUID ?? '').trim();
				if (!UID.test(sop)) continue;
				// An instance never changes once stored: what a manifest recorded stands.
				const done = previous?.instances[sop];
				if (done) {
					instances[sop] = done;
					continue;
				}
				const left = previous?.skipped[sop];
				if (left) {
					skipped[sop] = left;
					continue;
				}
				changed = true;
				const plan = planInstance(tags, await transferSyntaxOf(orthancId));
				if (!plan.ok) {
					skipped[sop] = plan.reason;
					continue;
				}
				const ctx = {
					study: studyInstanceUid,
					series: seriesUid,
					sop,
					orthancId,
					signal,
				};
				const frames = Array.from({ length: plan.frames }, (_, at) => at + 1);
				let complete = true;
				for (
					let from = 0;
					from < frames.length && complete;
					from += options.concurrency
				) {
					signal?.throwIfAborted();
					const batch = frames.slice(from, from + options.concurrency);
					const results = await Promise.all(
						batch.map((frame) => transcodeFrame(ctx, plan, frame)),
					);
					complete = results.every(Boolean);
				}
				if (complete)
					instances[sop] = { series: seriesUid, frames: plan.frames };
				else skipped[sop] = 'encode-failed';
			}
		}

		if (!changed && previous && previous.instanceCount === seen)
			return { status: 'unchanged' };
		await writeManifest(store, {
			version: 1,
			encoder: ENCODER_ID,
			studyInstanceUid,
			instanceCount: seen,
			instances,
			skipped,
			completedAt: now().toISOString(),
		});
		const result = {
			status: 'done',
			instances: Object.keys(instances).length,
			skipped: Object.keys(skipped).length,
		} as const;
		log.info('study transcoded', { study: studyInstanceUid, ...result });
		return result;
	}

	return {
		async transcodeStudy(studyInstanceUid, call = {}) {
			try {
				return await run(studyInstanceUid, call.signal);
			} catch (error) {
				// The study was deleted while the job ran: nothing left to do.
				if (error instanceof OrthancError && error.code === 'orthanc.not-found')
					return { status: 'gone' };
				throw error;
			}
		},
	};
}
