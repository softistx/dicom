import { createLogger } from '@softistx/telemetry';
import type { Metrics } from '../metrics';
import { type OrthancClient, OrthancError } from '../orthanc';
import { ENCODER_ID, type Encoder } from './encoder';
import type { Tags } from './geometry';
import {
	type Manifest,
	type ObjectStore,
	readManifest,
	writeManifest,
} from './store';
import { transcodeInstance } from './transcode-instance';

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

interface StudyWalk {
	readonly studyInstanceUid: string;
	readonly series: SeriesView[];
	readonly previous: Awaited<ReturnType<typeof readManifest>>;
	readonly signal: AbortSignal | undefined;
}

/** What a study holds, each new instance transcoded on the way. */
async function transcodeSeries(
	options: TranscoderOptions,
	{ studyInstanceUid, series, previous, signal }: StudyWalk,
) {
	const { orthanc } = options;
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
			const outcome = await transcodeInstance(
				options,
				{
					study: studyInstanceUid,
					series: seriesUid,
					sop,
					orthancId,
					signal,
				},
				tags,
			);
			if ('skipped' in outcome) skipped[sop] = outcome.skipped;
			else instances[sop] = { series: seriesUid, frames: outcome.frames };
		}
	}

	return { instances, skipped, seen, changed };
}

async function run(
	options: TranscoderOptions,
	studyInstanceUid: string,
	signal: AbortSignal | undefined,
): Promise<TranscodeResult> {
	const { orthanc, store } = options;
	const now = options.now ?? (() => new Date());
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
	const { instances, skipped, seen, changed } = await transcodeSeries(options, {
		studyInstanceUid,
		series,
		previous,
		signal,
	});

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

export function createTranscoder(options: TranscoderOptions): Transcoder {
	return {
		async transcodeStudy(studyInstanceUid, call = {}) {
			try {
				return await run(options, studyInstanceUid, call.signal);
			} catch (error) {
				// The study was deleted while the job ran: nothing left to do.
				if (error instanceof OrthancError && error.code === 'orthanc.not-found')
					return { status: 'gone' };
				throw error;
			}
		},
	};
}
