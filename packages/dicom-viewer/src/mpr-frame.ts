import type { Types } from '@cornerstonejs/core';
import type { FrameState } from './stack-events';

/** The frame state of the planes, read on the axial one. */
export function readPlaneFrame(
	axial: Types.IVolumeViewport,
	imageCount: number,
	playing: boolean,
): FrameState {
	const voi = (
		axial.getProperties() as
			| { voiRange?: { lower: number; upper: number } }
			| undefined
	)?.voiRange;
	return {
		index: Math.max(0, axial.getSliceIndex?.() ?? 0),
		count: axial.getNumberOfSlices?.() ?? imageCount,
		refining: false,
		window: voi
			? {
					width: Math.round(voi.upper - voi.lower),
					center: Math.round((voi.upper + voi.lower) / 2),
				}
			: null,
		zoom: axial.getZoom?.() ?? null,
		invert: Boolean(axial.getProperties()?.invert),
		playing,
	};
}
