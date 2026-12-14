/**
 * What a frame request asks for, read from its `Accept` header, and which frame
 * of which instance a path names. Both are strict: anything not understood
 * means "serve the original", never an error.
 */

/** The HTJ2K transfer syntaxes (DICOM PS3.5): lossless, lossless RPCL, and lossless-or-lossy. */
export const HTJ2K_LOSSLESS = '1.2.840.10008.1.2.4.201';
export const HTJ2K_LOSSLESS_RPCL = '1.2.840.10008.1.2.4.202';
export const HTJ2K_LOSSY = '1.2.840.10008.1.2.4.203';
const HTJ2K = new Set([HTJ2K_LOSSLESS, HTJ2K_LOSSLESS_RPCL, HTJ2K_LOSSY]);

/** The two media types a frame part may carry: a raw codestream (`image/jphc`) or the generic one. */
const MEDIA = new Set(['image/jphc', 'application/octet-stream']);

export interface Htj2kRequest {
	/** The transfer syntax the answer declares: the one the client named. */
	readonly transferSyntax: string;
	/** The part media type the client asked for. */
	readonly mediaType: 'image/jphc' | 'application/octet-stream';
}

interface Entry {
	readonly q: number;
	readonly index: number;
	readonly request: Htj2kRequest | undefined;
}

/**
 * The HTJ2K representation the client prefers, or undefined when its first
 * choice (highest `q`, then first listed) is anything else: the stored frames
 * stay the answer unless HTJ2K is what the client wants most. A client that
 * lists `transfer-syntax=*` or no syntax first is asking for the original.
 */
export function htj2kRequest(accept: string | null): Htj2kRequest | undefined {
	if (!accept || accept.length > 512) return undefined;
	const entries: Entry[] = accept.split(',').map((raw, index) => {
		const [type, ...params] = raw.split(';').map((part) => part.trim());
		let q = 1;
		let mediaType: string | undefined;
		let syntax: string | undefined;
		for (const param of params) {
			const eq = param.indexOf('=');
			if (eq < 0) continue;
			const key = param.slice(0, eq).trim().toLowerCase();
			const value = param
				.slice(eq + 1)
				.trim()
				.replace(/^"(.*)"$/, '$1');
			if (key === 'q') q = Number.parseFloat(value);
			else if (key === 'type') mediaType = value.toLowerCase();
			else if (key === 'transfer-syntax') syntax = value;
		}
		const part = (type ?? '').toLowerCase();
		const isHtj2k =
			part === 'multipart/related' &&
			syntax !== undefined &&
			HTJ2K.has(syntax) &&
			mediaType !== undefined &&
			MEDIA.has(mediaType);
		return {
			q: Number.isFinite(q) ? q : 0,
			index,
			request: isHtj2k
				? {
						transferSyntax: syntax as string,
						mediaType: mediaType as Htj2kRequest['mediaType'],
					}
				: undefined,
		};
	});
	const best = entries
		.filter((entry) => entry.q > 0)
		.sort((a, b) => b.q - a.q || a.index - b.index)[0];
	return best?.request;
}

export interface FrameRequest {
	readonly study: string;
	readonly series: string;
	readonly instance: string;
	/** 1-based, in the order asked. */
	readonly frames: readonly number[];
}

const FRAME_PATH =
	/^\/dicom-web\/studies\/([0-9.]+)\/series\/([0-9.]+)\/instances\/([0-9.]+)\/frames\/([0-9,]+)$/;

/** The frames a parsed Orthanc path (see `parseDicomwebPath`) names; undefined for any other path. */
export function parseFrameRequest(
	orthancPath: string,
): FrameRequest | undefined {
	const match = FRAME_PATH.exec(orthancPath);
	if (!match) return undefined;
	const [, study, series, instance, list] = match as unknown as [
		string,
		string,
		string,
		string,
		string,
	];
	const frames = list.split(',').map(Number);
	if (!frames.every((frame) => Number.isInteger(frame) && frame >= 1))
		return undefined;
	if (new Set(frames).size !== frames.length) return undefined;
	return { study, series, instance, frames };
}
