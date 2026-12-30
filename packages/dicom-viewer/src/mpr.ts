import { ToolGroupManager } from '@cornerstonejs/tools';
import { captureRendered } from './capture';
import { type Cine, createCine } from './cine';
import { initEngine } from './engine';
import { readPlaneFrame } from './mpr-frame';
import type { MprElements } from './mpr-orientations';
import { watchPlanes } from './mpr-plane-events';
import {
	createPlaneReadingTools,
	createPlaneToolGroup,
	registerCrosshairs,
} from './mpr-tools';
import { createPlaneViewports } from './mpr-viewports';
import { createPlaneVolume } from './mpr-volume';
import type { StackController } from './stack';
import type { FrameState, StackCallbacks } from './stack-events';

let counter = 0;

/**
 * Three linked planes (axial, coronal, sagittal) of one series, with the same controller
 * shape as the stack, so the viewer drives either one. Index and count follow the axial plane.
 */
export async function createMprController(
	elements: MprElements,
	callbacks: StackCallbacks,
): Promise<StackController> {
	await initEngine();
	registerCrosshairs();
	counter += 1;
	const id = `dicom-mpr-${counter}`;
	const { engine, unwatch, ids, viewports, axial } = createPlaneViewports(
		id,
		elements,
	);
	const groupId = `${id}-tools`;
	const group = createPlaneToolGroup(groupId, ids, engine.id);

	let cine: Cine | null = null;
	const volume = createPlaneVolume({
		id,
		engine,
		viewportIds: ids,
		group,
		changed: () => emit(),
	});
	const readFrameState = (): FrameState =>
		readPlaneFrame(axial, volume.imageCount, cine?.playing ?? false);
	const emit = (): void => callbacks.onFrame(readFrameState());
	cine = createCine(() => {
		const last = readFrameState().count - 1;
		scrollTo(readFrameState().index >= last ? 0 : readFrameState().index + 1);
	}, emit);
	const tools = createPlaneReadingTools(group, viewports, () => {
		engine.render();
		emit();
	});

	const unwatchPlanes = watchPlanes({
		elements,
		viewports,
		axial,
		knows: volume.has,
		changed: emit,
		failed: callbacks.onFrameError,
	});

	function scrollTo(index: number): void {
		const { count, index: now } = readFrameState();
		const next = Math.max(0, Math.min(count - 1, index));
		if (next !== now) axial.scroll(next - now);
	}

	return {
		show: volume.show,
		scrollTo,
		capture: (labels) => captureRendered(axial, axial.element, labels),
		scrollBy(delta) {
			scrollTo(readFrameState().index + delta);
		},
		reload: volume.reload,
		tools,
		cine,
		get index() {
			return readFrameState().index;
		},
		get count() {
			return readFrameState().count;
		},
		destroy() {
			cine.stop();
			unwatch();
			unwatchPlanes();
			ToolGroupManager.destroyToolGroup(groupId);
			engine.destroy();
		},
	};
}
