// biome-ignore-all lint/style/useNamingConvention: DICOM keywords are PascalCase
import { bytesPerFrame, type FrameGeometry } from './encoder';

/**
 * Which instances the transcoder takes, decided from Orthanc's simplified
 * tags and the stored transfer syntax. What it cannot encode losslessly with
 * certainty is left as stored (the viewer then gets the original), never
 * encoded approximately.
 */

const IMPLICIT_LE = '1.2.840.10008.1.2';
const EXPLICIT_LE = '1.2.840.10008.1.2.1';
/** A frame's raw pixels are held in memory while it encodes. */
export const MAX_FRAME_BYTES = 256 * 1024 * 1024;
export const MAX_FRAMES_PER_INSTANCE = 2000;

/** The tags read from Orthanc's `simplified-tags`, keyed by keyword. */
export interface Tags {
	readonly PhotometricInterpretation?: unknown;
	readonly SamplesPerPixel?: unknown;
	readonly Rows?: unknown;
	readonly Columns?: unknown;
	readonly BitsAllocated?: unknown;
	readonly BitsStored?: unknown;
	readonly HighBit?: unknown;
	readonly PixelRepresentation?: unknown;
	readonly PlanarConfiguration?: unknown;
	readonly NumberOfFrames?: unknown;
	readonly SOPInstanceUID?: unknown;
}

export type Plan =
	| {
			readonly ok: true;
			readonly geometry: FrameGeometry;
			readonly frames: number;
	  }
	| { readonly ok: false; readonly reason: string };

const int = (value: unknown): number | undefined => {
	if (typeof value !== 'string' && typeof value !== 'number') return undefined;
	const text = String(value).trim();
	return /^[0-9]{1,9}$/.test(text) ? Number(text) : undefined;
};

export function planInstance(tags: Tags, transferSyntax: string): Plan {
	const refuse = (reason: string): Plan => ({ ok: false, reason });
	if (transferSyntax !== IMPLICIT_LE && transferSyntax !== EXPLICIT_LE)
		return refuse('source-compressed');
	const photometric = String(tags.PhotometricInterpretation ?? '').trim();
	const samplesPerPixel = int(tags.SamplesPerPixel);
	if (photometric === 'MONOCHROME1' || photometric === 'MONOCHROME2') {
		if (samplesPerPixel !== 1) return refuse('samples');
	} else if (photometric === 'RGB') {
		if (samplesPerPixel !== 3) return refuse('samples');
	} else return refuse('photometric');

	const rows = int(tags.Rows);
	const columns = int(tags.Columns);
	const bitsAllocated = int(tags.BitsAllocated);
	const bitsStored = int(tags.BitsStored);
	const highBit = int(tags.HighBit);
	const representation = int(tags.PixelRepresentation) ?? 0;
	if (
		rows === undefined ||
		columns === undefined ||
		rows < 1 ||
		columns < 1 ||
		rows > 65_535 ||
		columns > 65_535
	)
		return refuse('size');
	if (bitsAllocated !== 8 && bitsAllocated !== 16) return refuse('bits');
	if (
		bitsStored === undefined ||
		bitsStored < 1 ||
		bitsStored > bitsAllocated ||
		highBit !== bitsStored - 1
	)
		return refuse('bits');
	if (representation !== 0 && representation !== 1) return refuse('bits');
	const planar = int(tags.PlanarConfiguration) ?? 0;
	if (planar !== 0 && planar !== 1) return refuse('planar');
	const frames =
		tags.NumberOfFrames === undefined ? 1 : int(tags.NumberOfFrames);
	if (frames === undefined || frames < 1 || frames > MAX_FRAMES_PER_INSTANCE)
		return refuse('frames');

	const geometry: FrameGeometry = {
		rows,
		columns,
		samplesPerPixel: samplesPerPixel as number,
		bitsAllocated,
		bitsStored,
		signed: representation === 1,
		planarConfiguration: planar as 0 | 1,
	};
	if (bytesPerFrame(geometry) > MAX_FRAME_BYTES) return refuse('size');
	return { ok: true, geometry, frames };
}

/**
 * True when every sample fits the declared bit depth. Samples carrying anything
 * above BitsStored (an overlay in the spare bits) would not survive a lossless
 * encode at that depth, so such a frame is left as stored.
 */
export function fitsBitDepth(
	pixels: Uint8Array,
	geometry: FrameGeometry,
): boolean {
	if (geometry.bitsStored === geometry.bitsAllocated) return true;
	const view = new DataView(
		pixels.buffer,
		pixels.byteOffset,
		pixels.byteLength,
	);
	const wide = geometry.bitsAllocated === 16;
	const low = geometry.signed ? -(2 ** (geometry.bitsStored - 1)) : 0;
	const high = geometry.signed
		? 2 ** (geometry.bitsStored - 1) - 1
		: 2 ** geometry.bitsStored - 1;
	const step = wide ? 2 : 1;
	for (let at = 0; at < pixels.length; at += step) {
		const value = wide
			? geometry.signed
				? view.getInt16(at, true)
				: view.getUint16(at, true)
			: geometry.signed
				? view.getInt8(at)
				: view.getUint8(at);
		if (value < low || value > high) return false;
	}
	return true;
}
