import { Enums, RenderingEngine, type Types } from '@cornerstonejs/core';
import { watchResize } from './engine';
import { MPR_PLANES, type MprElements, ORIENTATION } from './mpr-orientations';

/** A rendering engine with one orthographic viewport per plane. */
export function createPlaneViewports(id: string, elements: MprElements) {
	const engine = new RenderingEngine(`${id}-engine`);
	const unwatch = watchResize(
		MPR_PLANES.map((plane) => elements[plane]),
		engine,
	);
	const ids = MPR_PLANES.map((plane) => `${id}-${plane}`);
	engine.setViewports(
		MPR_PLANES.map((plane, i) => ({
			viewportId: ids[i] as string,
			type: Enums.ViewportType.ORTHOGRAPHIC,
			element: elements[plane],
			defaultOptions: { orientation: ORIENTATION[plane] },
		})),
	);
	const viewports = ids.map(
		(viewportId) => engine.getViewport(viewportId) as Types.IVolumeViewport,
	);
	const axial = viewports[0] as Types.IVolumeViewport;
	return { engine, unwatch, ids, viewports, axial };
}
