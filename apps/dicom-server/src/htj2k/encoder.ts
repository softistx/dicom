import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * The HTJ2K encoder: the pinned OpenJPH `ojph_compress` run as a bounded
 * subprocess, one per frame.
 *
 * The bounds, all configurable (`HTJ2K_*`):
 * - `concurrency`: encoder processes alive at once, whatever the number of jobs;
 * - `timeoutMs`: one process is killed past it;
 * - `cpuSeconds` / `memoryMb`: `ulimit -t` / `ulimit -v` of the process;
 * - `nice`: it runs at a lower priority than the gateway.
 *
 * The limits are applied by a fixed `sh` script that takes every value as an
 * argument: nothing from a request or a DICOM file is ever part of a shell
 * string, and the binary is run with an argument vector, never through a shell.
 */

/** Pinned with the binary in the Dockerfile (a spec keeps both in step). */
export const OPENJPH_VERSION = '0.33.0';
/** Part of every stored key: a change of encoder or settings never mixes with older frames. */
export const ENCODER_ID = `ojph-${OPENJPH_VERSION}-lossless-rpcl-1`;

export class EncodeError extends Error {
	readonly code: 'timeout' | 'failed' | 'aborted';
	constructor(
		code: 'timeout' | 'failed' | 'aborted',
		message: string,
		options?: { cause?: unknown },
	) {
		super(message, options);
		this.name = 'EncodeError';
		this.code = code;
	}
}

export interface FrameGeometry {
	readonly rows: number;
	readonly columns: number;
	/** 1 or 3. */
	readonly samplesPerPixel: number;
	/** 8 or 16. */
	readonly bitsAllocated: number;
	readonly bitsStored: number;
	readonly signed: boolean;
	/** 0: the samples of a pixel are together (R G B R G B); 1: one plane after another. */
	readonly planarConfiguration: 0 | 1;
}

export interface Encoder {
	/** The lossless HTJ2K codestream of one frame of uncompressed little-endian pixels. */
	encode(
		pixels: Uint8Array,
		geometry: FrameGeometry,
		options?: { signal?: AbortSignal },
	): Promise<Uint8Array>;
}

export interface EncoderOptions {
	readonly compressBin: string;
	readonly concurrency: number;
	readonly timeoutMs: number;
	/** 0 sets no limit. */
	readonly cpuSeconds: number;
	/** 0 sets no limit. */
	readonly memoryMb: number;
	readonly nice: number;
	readonly tmpDir: string;
}

/** Applies the limits, then replaces itself with the encoder: `cpu mem nice cmd args…`. */
const LAUNCH =
	'cpu=$1; mem=$2; nice=$3; shift 3; ' +
	'if [ "$cpu" -gt 0 ]; then ulimit -t "$cpu" || exit 126; fi; ' +
	'if [ "$mem" -gt 0 ]; then ulimit -v $((mem * 1024)) || exit 126; fi; ' +
	'exec nice -n "$nice" "$@"';

const MAX_STDERR = 400;

export function bytesPerFrame(geometry: FrameGeometry): number {
	return (
		geometry.rows *
		geometry.columns *
		geometry.samplesPerPixel *
		(geometry.bitsAllocated / 8)
	);
}

/** Interleaved samples (R G B R G B…) to one plane after another, which `.yuv` wants. */
export function toPlanar(
	pixels: Uint8Array,
	geometry: FrameGeometry,
): Uint8Array {
	if (geometry.samplesPerPixel === 1 || geometry.planarConfiguration === 1)
		return pixels;
	const width = geometry.bitsAllocated / 8;
	const count = geometry.rows * geometry.columns;
	const planes = geometry.samplesPerPixel;
	const out = new Uint8Array(pixels.length);
	for (let pixel = 0; pixel < count; pixel++) {
		for (let plane = 0; plane < planes; plane++) {
			const from = (pixel * planes + plane) * width;
			const to = (plane * count + pixel) * width;
			for (let byte = 0; byte < width; byte++)
				out[to + byte] = pixels[from + byte] as number;
		}
	}
	return out;
}

/** `ojph_compress` arguments for one raw `.yuv` frame (no shell: each is one argument). */
export function compressArguments(
	input: string,
	output: string,
	geometry: FrameGeometry,
): string[] {
	const smallest = Math.min(geometry.rows, geometry.columns);
	const decompositions = Math.min(
		5,
		Math.max(0, Math.floor(Math.log2(smallest))),
	);
	return [
		'-i',
		input,
		'-o',
		output,
		'-dims',
		`{${geometry.columns},${geometry.rows}}`,
		'-num_comps',
		String(geometry.samplesPerPixel),
		'-signed',
		String(geometry.signed),
		'-bit_depth',
		String(geometry.bitsStored),
		'-downsamp',
		'{1,1}',
		'-num_decomps',
		String(decompositions),
		'-reversible',
		'true',
		'-prog_order',
		'RPCL',
	];
}

/** At most `limit` holders at once; the rest wait in order. */
function semaphore(limit: number) {
	let free = limit;
	const waiting: Array<() => void> = [];
	return {
		async acquire(signal?: AbortSignal): Promise<() => void> {
			if (free === 0) {
				await new Promise<void>((resolve, reject) => {
					const wake = () => {
						signal?.removeEventListener('abort', onAbort);
						resolve();
					};
					const onAbort = () => {
						const at = waiting.indexOf(wake);
						if (at >= 0) waiting.splice(at, 1);
						reject(new EncodeError('aborted', 'The encoding was aborted.'));
					};
					waiting.push(wake);
					signal?.addEventListener('abort', onAbort, { once: true });
				});
			} else free -= 1;
			let released = false;
			return () => {
				if (released) return;
				released = true;
				const next = waiting.shift();
				if (next) next();
				else free += 1;
			};
		},
	};
}

export function createEncoder(options: EncoderOptions): Encoder {
	const slots = semaphore(options.concurrency);
	return {
		async encode(pixels, geometry, call = {}) {
			const expected = bytesPerFrame(geometry);
			if (pixels.length !== expected)
				throw new EncodeError(
					'failed',
					`Expected ${expected} bytes of pixels, got ${pixels.length}.`,
				);
			const release = await slots.acquire(call.signal);
			let directory: string | undefined;
			try {
				directory = await mkdtemp(join(options.tmpDir, 'htj2k-'));
				const input = join(directory, 'frame.yuv');
				const output = join(directory, 'frame.j2c');
				await Bun.write(input, toPlanar(pixels, geometry));
				const process = Bun.spawn(
					[
						'sh',
						'-c',
						LAUNCH,
						'htj2k',
						String(options.cpuSeconds),
						String(options.memoryMb),
						String(options.nice),
						options.compressBin,
						...compressArguments(input, output, geometry),
					],
					{
						stdin: 'ignore',
						stdout: 'ignore',
						stderr: 'pipe',
						cwd: directory,
						timeout: options.timeoutMs,
						killSignal: 'SIGKILL',
						...(call.signal ? { signal: call.signal } : {}),
					},
				);
				const stderrText = new Response(process.stderr).text();
				const code = await process.exited;
				if (call.signal?.aborted)
					throw new EncodeError('aborted', 'The encoding was aborted.');
				if (process.signalCode)
					throw new EncodeError(
						'timeout',
						`The encoder was stopped by ${process.signalCode} (a limit or the ${options.timeoutMs} ms timeout).`,
					);
				if (code !== 0) {
					// A grandchild may hold the pipe open: never wait long for the text.
					const stderr = await Promise.race([
						stderrText,
						new Promise<string>((resolve) => setTimeout(resolve, 500, '')),
					]);
					throw new EncodeError(
						'failed',
						`The encoder exited ${code}: ${stderr.trim().slice(0, MAX_STDERR)}`,
					);
				}
				const file = Bun.file(output);
				if (!(await file.exists()))
					throw new EncodeError('failed', 'The encoder wrote no codestream.');
				const stream = await file.bytes();
				// A codestream starts with the SOC marker.
				if (stream.length < 4 || stream[0] !== 0xff || stream[1] !== 0x4f)
					throw new EncodeError('failed', 'The encoder wrote no codestream.');
				return stream;
			} finally {
				release();
				if (directory) await rm(directory, { recursive: true, force: true });
			}
		},
	};
}
