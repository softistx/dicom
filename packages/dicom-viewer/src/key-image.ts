import type { KeyImage } from './types';

/**
 * What the host receives for a marked image. A viewport with no window leaves
 * `windowCenter` and `windowWidth` out, so the host never reads a made-up 0.
 */
export function keyImageOf(
	reference: Pick<
		KeyImage,
		'studyInstanceUid' | 'seriesInstanceUid' | 'sopInstanceUid' | 'frame'
	>,
	window: { center: number; width: number } | null | undefined,
	image: Blob,
): KeyImage {
	return {
		...reference,
		...(window
			? { windowCenter: window.center, windowWidth: window.width }
			: {}),
		image,
	};
}
