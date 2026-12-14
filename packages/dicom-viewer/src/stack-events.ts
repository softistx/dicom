import { Enums, eventTarget, type Types } from '@cornerstonejs/core';
import { annotation, Enums as ToolEnums } from '@cornerstonejs/tools';
import { type AnnotationLike, MEASURE_TOOL_NAMES } from './measurements';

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
	/** Where each measurement on the current image sits on the canvas, in CSS pixels. */
	onAnchors?(anchors: LabelAnchor[]): void;
}

export interface LabelAnchor {
	id: string;
	x: number;
	y: number;
}

const ANNOTATION_EVENTS = [
	ToolEnums.Events.ANNOTATION_COMPLETED,
	ToolEnums.Events.ANNOTATION_MODIFIED,
	ToolEnums.Events.ANNOTATION_REMOVED,
] as const;

/** Reports every measurement annotation after the events settle; returns the unwatch function. */
export function watchAnnotations(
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

interface HandledAnnotation extends AnnotationLike {
	data?:
		| {
				cachedStats?: Record<string, Record<string, unknown>> | undefined;
				handles?: { points?: Types.Point3[] | undefined } | undefined;
		  }
		| undefined;
}

/**
 * Reports, after each render, the canvas position of every measurement drawn on the image
 * on screen: the value labels are HTML beside the canvas, since Cornerstone's own text
 * boxes set a `style` attribute that a strict CSP refuses. Returns the unwatch function.
 */
export function watchAnchors(
	element: HTMLElement,
	viewport: Types.IStackViewport,
	report: (anchors: LabelAnchor[]) => void,
): () => void {
	let frame: number | null = null;
	const flush = (): void => {
		frame = null;
		const imageId = viewport.getCurrentImageId();
		const anchors: LabelAnchor[] = [];
		for (const item of annotation.state.getAllAnnotations() as HandledAnnotation[]) {
			const points = item.data?.handles?.points;
			if (
				!item.annotationUID ||
				!points?.length ||
				item.metadata?.referencedImageId !== imageId ||
				!MEASURE_TOOL_NAMES.includes(item.metadata?.toolName ?? '')
			)
				continue;
			const canvas = points.map((point) => viewport.worldToCanvas(point));
			anchors.push({
				id: item.annotationUID,
				x: canvas.reduce((sum, point) => sum + point[0], 0) / canvas.length,
				// Keep the label clear of the corner overlays (the window readout).
				y: Math.min(
					Math.max(...canvas.map((point) => point[1])),
					Math.max(0, element.clientHeight - 56),
				),
			});
		}
		report(anchors);
	};
	const onEvent = (): void => {
		if (frame === null) frame = requestAnimationFrame(flush);
	};
	const events = [
		ToolEnums.Events.ANNOTATION_RENDERED,
		Enums.Events.STACK_NEW_IMAGE,
		Enums.Events.CAMERA_MODIFIED,
	];
	for (const name of events) element.addEventListener(name, onEvent);
	return () => {
		if (frame !== null) cancelAnimationFrame(frame);
		for (const name of events) element.removeEventListener(name, onEvent);
	};
}

export function readFrame(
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

export interface Listening {
	viewportId: string;
	knows(imageId: string): boolean;
	refresh(refining?: boolean): void;
	failed(error: unknown, imageId: string): void;
}

/** Wires the viewport's events to the controller; returns the function that removes them. */
export function listen(element: HTMLElement, target: Listening): () => void {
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
