import { randomUUID } from 'node:crypto';
import type { Metrics } from '../metrics';
import {
	type Htj2kRequest,
	htj2kRequest,
	parseFrameRequest,
} from './negotiate';
import {
	frameKey,
	type Manifest,
	type ObjectStore,
	readManifest,
} from './store';

/**
 * Serves a stored HTJ2K frame in place of the original, or nothing. Anything
 * short of a complete answer (a syntax not asked for, a study not transcoded
 * yet, an instance left as stored, a missing or unreadable object) returns
 * undefined and the gateway streams Orthanc's original: the viewer is never
 * left without its image.
 */

export interface Htj2kAnswer {
	readonly contentType: string;
	/** The multipart answer; one frame at a time is read from storage. */
	readonly body: ReadableStream<Uint8Array>;
}

export interface Htj2kServer {
	serve(request: {
		readonly orthancPath: string;
		readonly accept: string | null;
	}): Promise<Htj2kAnswer | undefined>;
}

export interface Htj2kServerOptions {
	readonly store: ObjectStore;
	readonly metrics?: Pick<Metrics, 'count'>;
	/** How long a manifest is trusted before it is read again. */
	readonly manifestTtlMs?: number;
	readonly maxManifests?: number;
	readonly now?: () => number;
}

const encoder = new TextEncoder();

function multipart(
	first: Uint8Array,
	rest: readonly string[],
	read: (key: string) => Promise<Uint8Array>,
	request: Htj2kRequest,
): Htj2kAnswer {
	const boundary = `dicom-${randomUUID()}`;
	const head = encoder.encode(
		`--${boundary}\r\nContent-Type: ${request.mediaType}; transfer-syntax=${request.transferSyntax}\r\n\r\n`,
	);
	const crlf = encoder.encode('\r\n');
	const close = encoder.encode(`--${boundary}--\r\n`);
	const keys = [...rest];
	let held: Uint8Array | undefined = first;
	const body = new ReadableStream<Uint8Array>(
		{
			async pull(controller) {
				const key = held ? undefined : keys.shift();
				const frame = held ?? (key ? await read(key) : undefined);
				held = undefined;
				if (!frame) {
					controller.enqueue(close);
					controller.close();
					return;
				}
				controller.enqueue(head);
				controller.enqueue(frame);
				controller.enqueue(crlf);
			},
		},
		// Nothing is read ahead of what the caller takes.
		{ highWaterMark: 0 },
	);
	return {
		contentType: `multipart/related; type="${request.mediaType}"; boundary=${boundary}; transfer-syntax=${request.transferSyntax}`,
		body,
	};
}

export function createHtj2kServer(options: Htj2kServerOptions): Htj2kServer {
	const { store, metrics } = options;
	const ttl = options.manifestTtlMs ?? 15_000;
	const max = options.maxManifests ?? 256;
	const now = options.now ?? Date.now;
	const cache = new Map<
		string,
		{ at: number; manifest: Manifest | undefined }
	>();

	async function manifestOf(study: string): Promise<Manifest | undefined> {
		const hit = cache.get(study);
		if (hit && now() - hit.at < ttl) return hit.manifest;
		const manifest = await readManifest(store, study);
		cache.delete(study);
		if (cache.size >= max) {
			const oldest = cache.keys().next().value;
			if (oldest !== undefined) cache.delete(oldest);
		}
		cache.set(study, { at: now(), manifest });
		return manifest;
	}

	/** A frame already announced: missing now, the answer is cut off, not completed. */
	async function frameBytes(key: string): Promise<Uint8Array> {
		try {
			const bytes = await store.bytes(key);
			if (bytes) return bytes;
			throw new Error('a stored frame disappeared while it was served');
		} catch (error) {
			metrics?.count('dicom_htj2k_requests_total', { result: 'error' });
			throw error;
		}
	}

	return {
		async serve({ orthancPath, accept }) {
			const asked = htj2kRequest(accept);
			if (!asked) return undefined;
			const frame = parseFrameRequest(orthancPath);
			if (!frame) return undefined;
			try {
				const manifest = await manifestOf(frame.study);
				const entry = manifest?.instances[frame.instance];
				if (
					!entry ||
					entry.series !== frame.series ||
					frame.frames.some((number) => number > entry.frames)
				) {
					metrics?.count('dicom_htj2k_requests_total', { result: 'miss' });
					return undefined;
				}
				const keys = frame.frames.map((number) =>
					frameKey(frame.study, frame.series, frame.instance, number),
				);
				// All checked before the answer starts, so that a miss still means
				// the original; the bytes are then read one frame at a time.
				const present = await Promise.all(keys.map((key) => store.exists(key)));
				const [head, ...rest] = keys;
				const first =
					head && present.every(Boolean) ? await store.bytes(head) : undefined;
				if (!first) {
					metrics?.count('dicom_htj2k_requests_total', { result: 'miss' });
					return undefined;
				}
				metrics?.count('dicom_htj2k_requests_total', { result: 'served' });
				return multipart(first, rest, frameBytes, asked);
			} catch {
				metrics?.count('dicom_htj2k_requests_total', { result: 'error' });
				return undefined;
			}
		},
	};
}
