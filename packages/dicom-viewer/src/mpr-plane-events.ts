import { Enums, type Types } from '@cornerstonejs/core';
import { MPR_PLANES, type MprElements } from './mpr-orientations';
import { listen } from './stack-events';

/**
 * The three planes show one window: a change in one is copied to the others. Returns
 * the function that unlinks them.
 */
function linkPlaneWindows(
	elements: MprElements,
	viewports: readonly Types.IVolumeViewport[],
	changed: () => void,
): () => void {
	const onVoi = (event: Event): void => {
		const detail = (
			event as CustomEvent<{
				viewportId: string;
				range: { lower: number; upper: number };
			}>
		).detail;
		for (const viewport of viewports) {
			if (viewport.id === detail.viewportId) continue;
			const own = (
				viewport.getProperties() as
					| { voiRange?: { lower: number; upper: number } }
					| undefined
			)?.voiRange;
			if (own?.lower === detail.range.lower && own.upper === detail.range.upper)
				continue;
			viewport.setProperties({ voiRange: detail.range });
			viewport.render();
		}
		changed();
	};
	for (const plane of MPR_PLANES)
		elements[plane].addEventListener(Enums.Events.VOI_MODIFIED, onVoi);
	return () => {
		for (const plane of MPR_PLANES)
			elements[plane].removeEventListener(Enums.Events.VOI_MODIFIED, onVoi);
	};
}

/**
 * Keeps the frame in step with the planes: their shared window, the camera and the image
 * events of the axial plane. Returns the function that stops watching.
 */
export function watchPlanes(watch: {
	elements: MprElements;
	viewports: readonly Types.IVolumeViewport[];
	axial: Types.IVolumeViewport;
	knows(imageId: string): boolean;
	changed(): void;
	failed(raw: unknown, imageId: string): void;
}): () => void {
	const { axial, changed } = watch;
	const unlinkWindows = linkPlaneWindows(
		watch.elements,
		watch.viewports,
		changed,
	);
	const onCamera = (): void => changed();
	axial.element.addEventListener(Enums.Events.CAMERA_MODIFIED, onCamera);
	const unlisten = listen(axial.element, {
		viewportId: axial.id,
		knows: watch.knows,
		refresh: () => changed(),
		failed: watch.failed,
	});
	return () => {
		unlisten();
		unlinkWindows();
		axial.element.removeEventListener(Enums.Events.CAMERA_MODIFIED, onCamera);
	};
}
