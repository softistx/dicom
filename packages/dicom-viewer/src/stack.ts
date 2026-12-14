import { cache, Enums, RenderingEngine, type Types } from '@cornerstonejs/core';
import { utilities as metadataUtilities } from '@cornerstonejs/metadata';
import {
	annotation,
	ToolGroupManager,
	utilities as toolUtilities,
} from '@cornerstonejs/tools';
import { type CaptureLabel, captureViewport } from './capture';
import { type Cine, createCine } from './cine';
import type { DicomJsonInstance, LoadedSeries } from './dicomweb';
import { initEngine, watchResize } from './engine';
import { createReadingTools, type ReadingTools } from './reading-tools';
import {
	listen,
	readFrame,
	type StackCallbacks,
	watchAnchors,
	watchAnnotations,
} from './stack-events';

export type { FrameState, StackCallbacks } from './stack-events';

let counter = 0;

export interface StackController {
	/** Shows a series; resolves once the first image was asked for. */
	show(series: LoadedSeries, startIndex?: number): Promise<void>;
	scrollTo(index: number): void;
	scrollBy(delta: number): void;
	/** Loads the current stack again, at the image on screen (after a ticket renewal). */
	reload(): Promise<void>;
	/** A PNG of the image on screen, annotations and measurement values included. */
	capture(labels: readonly CaptureLabel[]): Promise<Blob>;
	readonly tools: ReadingTools;
	readonly cine: Cine;
	readonly index: number;
	readonly count: number;
	destroy(): void;
}

export interface StackOptions {
	/**
	 * The second pane of a comparison: it leaves Cornerstone's image cache and the
	 * measurements alone, since both belong to the first pane.
	 */
	secondary?: boolean;
}

export async function createStackController(
	element: HTMLDivElement,
	callbacks: StackCallbacks,
	options: StackOptions = {},
): Promise<StackController> {
	await initEngine();
	counter += 1;
	const id = `dicom-viewer-${counter}`;
	const engine = new RenderingEngine(`${id}-engine`);
	engine.enableElement({
		viewportId: id,
		element,
		type: Enums.ViewportType.STACK,
	});
	const viewport = engine.getViewport(id) as Types.IStackViewport;

	const toolGroup = ToolGroupManager.createToolGroup(`${id}-tools`);
	if (!toolGroup) throw new Error('The tool group could not be created');
	const tools = createReadingTools(toolGroup, viewport, element, () => emit());
	toolGroup.addViewport(id, engine.id);

	let imageIds: string[] = [];
	let refining = false;
	let cine: Cine | null = null;
	const emit = (): void =>
		callbacks.onFrame(
			readFrame(viewport, imageIds.length, refining, cine?.playing ?? false),
		);
	cine = createCine(() => {
		const last = imageIds.length - 1;
		scrollTo(
			viewport.getCurrentImageIdIndex() >= last
				? 0
				: viewport.getCurrentImageIdIndex() + 1,
		);
	}, emit);
	const unwatch = watchAnnotations((annotations) =>
		callbacks.onAnnotations?.(
			annotations.filter((item) =>
				imageIds.includes(item.metadata?.referencedImageId ?? ''),
			),
		),
	);
	const unresize = watchResize([element], engine);
	const unanchor = watchAnchors(element, viewport, (anchors) =>
		callbacks.onAnchors?.(anchors),
	);
	const unlisten = listen(element, {
		viewportId: id,
		knows: (imageId) => imageIds.includes(imageId),
		refresh(next) {
			if (next !== undefined) refining = next;
			emit();
		},
		failed: callbacks.onFrameError,
	});

	async function setStack(index: number): Promise<void> {
		await viewport.setStack(imageIds, index);
		viewport.render();
		emit();
		toolUtilities.stackPrefetch?.enable(element);
	}

	function scrollTo(index: number): void {
		const next = Math.max(0, Math.min(imageIds.length - 1, index));
		void viewport.scroll(next - viewport.getCurrentImageIdIndex());
	}

	return {
		async show(series, startIndex) {
			for (const [imageId, metadata] of series.metadata) {
				await metadataUtilities.addDicomWebInstance(
					imageId,
					metadata as DicomJsonInstance,
				);
			}
			imageIds = series.images.map((image) => image.imageId);
			if (!options.secondary) cache.purgeCache();
			await setStack(
				Math.min(
					startIndex ?? Math.floor(imageIds.length / 2),
					imageIds.length - 1,
				),
			);
		},
		scrollTo,
		capture(labels) {
			viewport.render();
			return captureViewport(
				viewport.getCanvas(),
				element.querySelector<SVGSVGElement>('svg.svg-layer'),
				labels,
			);
		},
		tools,
		cine,
		scrollBy(delta) {
			scrollTo(viewport.getCurrentImageIdIndex() + delta);
		},
		async reload() {
			if (imageIds.length === 0) return;
			if (!options.secondary) cache.purgeCache();
			await setStack(viewport.getCurrentImageIdIndex());
		},
		get index() {
			return viewport.getCurrentImageIdIndex();
		},
		get count() {
			return imageIds.length;
		},
		destroy() {
			cine.stop();
			unwatch();
			unanchor();
			unresize();
			unlisten();
			if (!options.secondary) annotation.state.removeAllAnnotations();
			toolUtilities.stackPrefetch?.disable(element);
			ToolGroupManager.destroyToolGroup(`${id}-tools`);
			engine.destroy();
		},
	};
}
