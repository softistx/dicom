import { createLogger } from '@softistx/telemetry';
import type { Metrics } from '../metrics';
import type { OrthancClient } from '../orthanc';
import { EncodeError, type Encoder } from './encoder';
import { fitsBitDepth, planInstance, type Tags } from './geometry';
import { frameKey, type Manifest, type ObjectStore } from './store';

const log = createLogger('dicom-server.htj2k');

type Orthanc = Pick<OrthancClient, 'stream'>;

export interface InstanceDependencies {
	readonly orthanc: Orthanc;
	readonly store: ObjectStore;
	readonly encoder: Encoder;
	readonly metrics?: Pick<Metrics, 'count'>;
	/** Frames of one instance encoded at once (the encoder's own limit still applies). */
	readonly concurrency: number;
}

export interface InstanceAddress {
	readonly study: string;
	readonly series: string;
	readonly sop: string;
	readonly orthancId: string;
	readonly signal: AbortSignal | undefined;
}

export type InstanceOutcome =
	| { readonly frames: number }
	| { readonly skipped: Manifest['skipped'][string] };

async function readText(response: Response): Promise<string> {
	return (await response.text()).replaceAll('\0', '').trim();
}

async function transferSyntaxOf(
	orthanc: Orthanc,
	orthancId: string,
): Promise<string> {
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
	orthanc: Orthanc,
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
	{ orthanc, store, encoder, metrics }: InstanceDependencies,
	ctx: InstanceAddress,
	plan: Extract<ReturnType<typeof planInstance>, { ok: true }>,
	frame: number,
): Promise<boolean> {
	const key = frameKey(ctx.study, ctx.series, ctx.sop, frame);
	if (await store.exists(key)) {
		metrics?.count('dicom_htj2k_frames_total', { result: 'reused' });
		return true;
	}
	const pixels = await rawFrame(orthanc, ctx.orthancId, frame);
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

/** Every frame of one instance, a batch at a time; stops at the first batch with a failure. */
export async function transcodeInstance(
	dependencies: InstanceDependencies,
	ctx: InstanceAddress,
	tags: Tags,
): Promise<InstanceOutcome> {
	const { orthanc, concurrency } = dependencies;
	const { signal } = ctx;
	const plan = planInstance(
		tags,
		await transferSyntaxOf(orthanc, ctx.orthancId),
	);
	if (!plan.ok) return { skipped: plan.reason };
	const frames = Array.from({ length: plan.frames }, (_, at) => at + 1);
	let complete = true;
	for (let from = 0; from < frames.length && complete; from += concurrency) {
		signal?.throwIfAborted();
		const batch = frames.slice(from, from + concurrency);
		const results = await Promise.all(
			batch.map((frame) => transcodeFrame(dependencies, ctx, plan, frame)),
		);
		complete = results.every(Boolean);
	}
	return complete ? { frames: plan.frames } : { skipped: 'encode-failed' };
}
