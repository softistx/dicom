import {
	cache,
	Enums,
	RenderingEngine,
	setVolumesForViewports,
	type Types,
	volumeLoader,
} from '@cornerstonejs/core';
import { utilities as metadataUtilities } from '@cornerstonejs/metadata';
import {
	addTool,
	CrosshairsTool,
	PanTool,
	StackScrollTool,
	Enums as ToolEnums,
	ToolGroupManager,
	type Types as ToolTypes,
	WindowLevelTool,
	ZoomTool,
} from '@cornerstonejs/tools';
import { captureViewport } from './capture';
import { type Cine, createCine } from './cine';
import type { DicomJsonInstance, SeriesSummary } from './dicomweb';
import { initEngine, watchResize } from './engine';
import type { ReadingTool, ReadingTools } from './reading-tools';
import type { StackController } from './stack';
import { type FrameState, listen, type StackCallbacks } from './stack-events';

const { MouseBindings } = ToolEnums;
let crosshairsRegistered = false;
const { OrientationAxis, ViewportType } = Enums;

/** The three planes, in the order the layout lists them: the large one first. */
export const MPR_PLANES = ['axial', 'coronal', 'sagittal'] as const;
export type MprPlane = (typeof MPR_PLANES)[number];

const ORIENTATION: Record<MprPlane, Enums.OrientationAxis> = {
	axial: OrientationAxis.AXIAL,
	coronal: OrientationAxis.CORONAL,
	sagittal: OrientationAxis.SAGITTAL,
};

/** A volume needs slices to resample: CT and MR with a handful of images. */
export function canReformat(series: SeriesSummary | undefined): boolean {
	if (!series) return false;
	return (
		['CT', 'MR'].includes(series.modality) && (series.instanceCount ?? 0) >= 3
	);
}

let counter = 0;

export type MprElements = Record<MprPlane, HTMLDivElement>;

/**
 * Three linked planes (axial, coronal, sagittal) of one series, with the same controller
 * shape as the stack, so the viewer drives either one. Index and count follow the axial plane.
 */
export async function createMprController(
	elements: MprElements,
	callbacks: StackCallbacks,
): Promise<StackController> {
	await initEngine();
	if (!crosshairsRegistered) {
		addTool(CrosshairsTool);
		crosshairsRegistered = true;
	}
	counter += 1;
	const id = `dicom-mpr-${counter}`;
	const engine = new RenderingEngine(`${id}-engine`);
	const unwatch = watchResize(
		MPR_PLANES.map((plane) => elements[plane]),
		engine,
	);
	const ids = MPR_PLANES.map((plane) => `${id}-${plane}`);
	engine.setViewports(
		MPR_PLANES.map((plane, i) => ({
			viewportId: ids[i] as string,
			type: ViewportType.ORTHOGRAPHIC,
			element: elements[plane],
			defaultOptions: { orientation: ORIENTATION[plane] },
		})),
	);
	const viewports = ids.map(
		(viewportId) => engine.getViewport(viewportId) as Types.IVolumeViewport,
	);
	const axial = viewports[0] as Types.IVolumeViewport;

	const groupId = `${id}-tools`;
	const group = ToolGroupManager.createToolGroup(groupId);
	if (!group) throw new Error('The tool group could not be created');
	for (const tool of [
		CrosshairsTool,
		StackScrollTool,
		WindowLevelTool,
		ZoomTool,
		PanTool,
	])
		group.addTool(tool.toolName);
	for (const viewportId of ids) group.addViewport(viewportId, engine.id);

	let imageIds: string[] = [];
	let volumeId = '';
	let selected: ReadingTool = 'scroll';
	let cine: Cine | null = null;

	const readFrameState = (): FrameState => {
		const voi = (
			axial.getProperties() as
				| { voiRange?: { lower: number; upper: number } }
				| undefined
		)?.voiRange;
		return {
			index: Math.max(0, axial.getSliceIndex?.() ?? 0),
			count: axial.getNumberOfSlices?.() ?? imageIds.length,
			refining: false,
			window: voi
				? {
						width: Math.round(voi.upper - voi.lower),
						center: Math.round((voi.upper + voi.lower) / 2),
					}
				: null,
			zoom: axial.getZoom?.() ?? null,
			invert: Boolean(axial.getProperties()?.invert),
			playing: cine?.playing ?? false,
		};
	};
	const emit = (): void => callbacks.onFrame(readFrameState());
	cine = createCine(() => {
		const last = readFrameState().count - 1;
		scrollTo(readFrameState().index >= last ? 0 : readFrameState().index + 1);
	}, emit);

	function applyTools(): void {
		const primary = (tool: ReadingTool): boolean =>
			tool === selected ||
			(tool === 'scroll' && !['window', 'zoom', 'pan'].includes(selected));
		const bind = (name: string, bindings: ToolTypes.IToolBinding[]): void => {
			group?.setToolPassive(name);
			if (bindings.length > 0) group?.setToolActive(name, { bindings });
		};
		bind(
			CrosshairsTool.toolName,
			primary('scroll') ? [{ mouseButton: MouseBindings.Primary }] : [],
		);
		bind(StackScrollTool.toolName, [{ mouseButton: MouseBindings.Wheel }]);
		bind(WindowLevelTool.toolName, [
			...(selected === 'window'
				? [{ mouseButton: MouseBindings.Primary }]
				: []),
		]);
		bind(ZoomTool.toolName, [
			{ mouseButton: MouseBindings.Secondary },
			{ numTouchPoints: 2 },
			...(selected === 'zoom' ? [{ mouseButton: MouseBindings.Primary }] : []),
		]);
		bind(PanTool.toolName, [
			{ mouseButton: MouseBindings.Auxiliary },
			...(selected === 'pan' ? [{ mouseButton: MouseBindings.Primary }] : []),
		]);
	}
	applyTools();

	const renderAll = (): void => {
		engine.render();
		emit();
	};
	const tools: ReadingTools = {
		select(tool) {
			// Measures belong to the stack; a plane view keeps the crosshair instead.
			selected = ['window', 'zoom', 'pan'].includes(tool) ? tool : 'scroll';
			applyTools();
		},
		get tool() {
			return selected;
		},
		setReadOnly() {},
		windowTo(width, center) {
			const half = Math.max(1, width) / 2;
			for (const viewport of viewports)
				viewport.setProperties({
					voiRange: { lower: center - half, upper: center + half },
				});
			renderAll();
		},
		windowBy(dWidth, dCenter) {
			const voi = (
				axial.getProperties() as
					| { voiRange?: { lower: number; upper: number } }
					| undefined
			)?.voiRange;
			if (!voi) return;
			const width = Math.max(1, voi.upper - voi.lower + dWidth);
			this.windowTo(width, (voi.upper + voi.lower) / 2 + dCenter);
		},
		toggleInvert() {
			const next = !axial.getProperties()?.invert;
			for (const viewport of viewports)
				viewport.setProperties({ invert: next });
			renderAll();
		},
		zoomBy(factor) {
			for (const viewport of viewports)
				viewport.setZoom(
					Math.min(20, Math.max(0.25, viewport.getZoom() * factor)),
				);
			renderAll();
		},
		panBy(dx, dy) {
			for (const viewport of viewports) {
				const [x, y] = viewport.getPan();
				viewport.setPan([x + dx, y + dy]);
			}
			renderAll();
		},
		reset() {
			for (const viewport of viewports) {
				viewport.resetProperties();
				viewport.resetCamera({ resetPan: true, resetZoom: true });
			}
			renderAll();
		},
		clearMeasures() {},
		removeMeasure() {},
	};

	// The three planes show one window: a change in one is copied to the others.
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
		emit();
	};
	for (const plane of MPR_PLANES)
		elements[plane].addEventListener(Enums.Events.VOI_MODIFIED, onVoi);
	const onCamera = (): void => emit();
	axial.element.addEventListener(Enums.Events.CAMERA_MODIFIED, onCamera);
	const unlisten = listen(axial.element, {
		viewportId: axial.id,
		knows: (imageId) => imageIds.includes(imageId),
		refresh: () => emit(),
		failed: callbacks.onFrameError,
	});

	async function setVolume(): Promise<void> {
		volumeId = `cornerstoneStreamingImageVolume:${id}-${Date.now()}`;
		const volume = await volumeLoader.createAndCacheVolume(volumeId, {
			imageIds,
		});
		(volume as { load?: () => void }).load?.();
		await setVolumesForViewports(engine, [{ volumeId }], ids);
		engine.render();
		// Crosshair centre: the middle of the volume.
		const crosshairs = group?.getToolInstance(CrosshairsTool.toolName) as
			| { computeToolCenter?: () => void }
			| undefined;
		crosshairs?.computeToolCenter?.();
		engine.render();
		emit();
	}

	function scrollTo(index: number): void {
		const { count, index: now } = readFrameState();
		const next = Math.max(0, Math.min(count - 1, index));
		if (next !== now) axial.scroll(next - now);
	}

	return {
		async show(series) {
			for (const [imageId, metadata] of series.metadata) {
				await metadataUtilities.addDicomWebInstance(
					imageId,
					metadata as DicomJsonInstance,
				);
			}
			imageIds = series.images.map((image) => image.imageId);
			cache.purgeCache();
			await setVolume();
		},
		scrollTo,
		capture(labels) {
			axial.render();
			return captureViewport(
				axial.getCanvas(),
				axial.element.querySelector<SVGSVGElement>('svg.svg-layer'),
				labels,
			);
		},
		scrollBy(delta) {
			scrollTo(readFrameState().index + delta);
		},
		async reload() {
			if (imageIds.length === 0) return;
			cache.purgeCache();
			await setVolume();
		},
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
			unlisten();
			for (const plane of MPR_PLANES)
				elements[plane].removeEventListener(Enums.Events.VOI_MODIFIED, onVoi);
			axial.element.removeEventListener(Enums.Events.CAMERA_MODIFIED, onCamera);
			ToolGroupManager.destroyToolGroup(groupId);
			engine.destroy();
		},
	};
}
