import {
	cache,
	Enums,
	eventTarget,
	RenderingEngine,
	type Types,
} from '@cornerstonejs/core';
import { utilities as metadataUtilities } from '@cornerstonejs/metadata';
import {
	annotation,
	Enums as ToolEnums,
	ToolGroupManager,
	utilities as toolUtilities,
} from '@cornerstonejs/tools';
import { type Cine, createCine } from './cine';
import type { DicomJsonInstance, LoadedSeries } from './dicomweb';
import { initEngine } from './engine';
import { type AnnotationLike, MEASURE_TOOL_NAMES } from './measurements';
import { createReadingTools, type ReadingTools } from './reading-tools';

export interface FrameState {
	index: number;
	count: number;
	/** True while a low resolution image is on screen and the full one is coming. */
	refining: boolean;
	window: { width: number; center: number } | null;
	zoom: number | null;
	invert: boolean;
	playing: boolean;
}

export interface StackCallbacks {
	onFrame(state: FrameState): void;
	/** A frame failed to load; `status` is the HTTP status when it could be told. */
	onFrameError(error: unknown, imageId: string): void;
	/** The measurements on screen changed (drawn, moved, removed); every one still kept. */
	onAnnotations?(annotations: AnnotationLike[]): void;
}

export interface StackController {
	/** Shows a series; resolves once the first image was asked for. */
	show(series: LoadedSeries, startIndex?: number): Promise<void>;
	scrollTo(index: number): void;
	scrollBy(delta: number): void;
	/** Loads the current stack again, at the image on screen (after a ticket renewal). */
	reload(): Promise<void>;
	readonly tools: ReadingTools;
	readonly cine: Cine;
	readonly index: number;
	readonly count: number;
	destroy(): void;
}

let counter = 0;

const ANNOTATION_EVENTS = [
	ToolEnums.Events.ANNOTATION_COMPLETED,
	ToolEnums.Events.ANNOTATION_MODIFIED,
	ToolEnums.Events.ANNOTATION_REMOVED,
] as const;

/** Reports every measurement annotation after the events settle; returns the unwatch function. */
function watchAnnotations(
	report: (annotations: AnnotationLike[]) => void,
): () => void {
	let timer: ReturnType<typeof setTimeout> | null = null;
	const flush = (): void => {
		timer = null;
		const all = (
			annotation.state.getAllAnnotations() as AnnotationLike[]
		).filter((item) =>
			MEASURE_TOOL_NAMES.includes(item.metadata?.toolName ?? ''),
		);
		report(all);
	};
	const onEvent = (): void => {
		if (timer !== null) clearTimeout(timer);
		timer = setTimeout(flush, 60);
	};
	for (const name of ANNOTATION_EVENTS)
		eventTarget.addEventListener(name, onEvent);
	return () => {
		if (timer !== null) clearTimeout(timer);
		for (const name of ANNOTATION_EVENTS)
			eventTarget.removeEventListener(name, onEvent);
	};
}

function readFrame(
	viewport: Types.IStackViewport,
	count: number,
	refining: boolean,
	playing: boolean,
): FrameState {
	const voi = viewport.getProperties().voiRange;
	const lower = voi?.lower ?? null;
	const upper = voi?.upper ?? null;
	return {
		index: viewport.getCurrentImageIdIndex(),
		count,
		refining,
		window:
			lower !== null && upper !== null
				? {
						width: Math.round(upper - lower),
						center: Math.round((upper + lower) / 2),
					}
				: null,
		zoom: viewport.getZoom?.() ?? null,
		invert: Boolean(viewport.getProperties().invert),
		playing,
	};
}

interface Listening {
	viewportId: string;
	knows(imageId: string): boolean;
	refresh(refining?: boolean): void;
	failed(error: unknown, imageId: string): void;
}

/** Wires the viewport's events to the controller; returns the function that removes them. */
function listen(element: HTMLElement, target: Listening): () => void {
	const onNewImage = (): void => target.refresh();
	const onRendered = (event: Event): void => {
		const detail = (
			event as CustomEvent<{ viewportId?: string; imageQualityStatus?: number }>
		).detail;
		if (detail?.viewportId && detail.viewportId !== target.viewportId) return;
		const status = detail?.imageQualityStatus;
		target.refresh(
			status !== undefined && status < Enums.ImageQualityStatus.FULL_RESOLUTION,
		);
	};
	const onFailed = (event: Event): void => {
		const detail = (event as CustomEvent<{ imageId?: string; error?: unknown }>)
			.detail;
		if (detail?.imageId && !target.knows(detail.imageId)) return;
		target.failed(detail?.error, detail?.imageId ?? '');
	};
	element.addEventListener(Enums.Events.STACK_NEW_IMAGE, onNewImage);
	element.addEventListener(Enums.Events.IMAGE_RENDERED, onRendered);
	element.addEventListener(Enums.Events.VOI_MODIFIED, onNewImage);
	eventTarget.addEventListener(Enums.Events.IMAGE_LOAD_FAILED, onFailed);
	return () => {
		element.removeEventListener(Enums.Events.STACK_NEW_IMAGE, onNewImage);
		element.removeEventListener(Enums.Events.IMAGE_RENDERED, onRendered);
		element.removeEventListener(Enums.Events.VOI_MODIFIED, onNewImage);
		eventTarget.removeEventListener(Enums.Events.IMAGE_LOAD_FAILED, onFailed);
	};
}

export async function createStackController(
	element: HTMLDivElement,
	callbacks: StackCallbacks,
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
			cache.purgeCache();
			await setStack(
				Math.min(
					startIndex ?? Math.floor(imageIds.length / 2),
					imageIds.length - 1,
				),
			);
		},
		scrollTo,
		tools,
		cine,
		scrollBy(delta) {
			scrollTo(viewport.getCurrentImageIdIndex() + delta);
		},
		async reload() {
			if (imageIds.length === 0) return;
			cache.purgeCache();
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
			unlisten();
			annotation.state.removeAllAnnotations();
			toolUtilities.stackPrefetch?.disable(element);
			ToolGroupManager.destroyToolGroup(`${id}-tools`);
			engine.destroy();
		},
	};
}
