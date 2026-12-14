import {
	cache,
	Enums,
	eventTarget,
	init as initCore,
	RenderingEngine,
	type Types,
	utilities,
} from '@cornerstonejs/core';
import dicomImageLoader from '@cornerstonejs/dicom-image-loader';
import { utilities as metadataUtilities } from '@cornerstonejs/metadata';
import {
	addTool,
	init as initTools,
	StackScrollTool,
	Enums as ToolEnums,
	ToolGroupManager,
	utilities as toolUtilities,
} from '@cornerstonejs/tools';
import type { DicomJsonInstance, LoadedSeries } from './dicomweb';
import { TICKET_HEADER, type TicketSession } from './ticket';

/** Sessions by DICOMweb root: the loader is a global, so it asks the root's session for its ticket. */
const sessions = new Map<string, TicketSession>();

export function registerSession(
	root: string,
	session: TicketSession,
): () => void {
	sessions.set(root, session);
	return () => {
		if (sessions.get(root) === session) sessions.delete(root);
	};
}

function sessionFor(url: string): TicketSession | undefined {
	let best: string | undefined;
	for (const root of sessions.keys()) {
		const bare = url.replace(/^wadors:/, '');
		if (bare.startsWith(root) && (!best || root.length > best.length))
			best = root;
	}
	return best ? sessions.get(best) : undefined;
}

let initialised: Promise<void> | null = null;

/** Progressive HTJ2K: a coarse decode first, then the full resolution, both streamed. */
const STACK_RETRIEVE = {
	stages: [
		{ id: 'preview', retrieveType: 'singleFast' },
		{ id: 'final', retrieveType: 'singleFinal' },
	],
	retrieveOptions: {
		singleFast: { streaming: true, decodeLevel: 3 },
		singleFinal: { streaming: true, decodeLevel: 0 },
	},
};

export function initEngine(): Promise<void> {
	initialised ??= (async () => {
		await initCore({
			debug: { statsOverlay: false },
			dangerouslyDisableFidelityIndicator: true,
		});
		await initTools();
		dicomImageLoader.init({
			maxWebWorkers: Math.min(
				4,
				Math.max(1, (navigator.hardwareConcurrency ?? 4) >> 1),
			),
			beforeSend: async (_xhr: unknown, imageId: string) => {
				const session = sessionFor(imageId);
				if (!session) return {};
				return { [TICKET_HEADER]: await session.current() };
			},
		});
		utilities.imageRetrieveMetadataProvider.add('stack', STACK_RETRIEVE);
		addTool(StackScrollTool);
	})();
	return initialised;
}

export interface FrameState {
	index: number;
	count: number;
	/** True while a low resolution image is on screen and the full one is coming. */
	refining: boolean;
	window: { width: number; center: number } | null;
	zoom: number | null;
}

export interface StackCallbacks {
	onFrame(state: FrameState): void;
	/** A frame failed to load; `status` is the HTTP status when it could be told. */
	onFrameError(error: unknown, imageId: string): void;
}

export interface StackController {
	/** Shows a series; resolves once the first image was asked for. */
	show(series: LoadedSeries, startIndex?: number): Promise<void>;
	scrollTo(index: number): void;
	scrollBy(delta: number): void;
	/** Loads the current stack again, at the image on screen (after a ticket renewal). */
	reload(): Promise<void>;
	readonly index: number;
	readonly count: number;
	destroy(): void;
}

let counter = 0;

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
	toolGroup?.addTool(StackScrollTool.toolName);
	toolGroup?.setToolActive(StackScrollTool.toolName, {
		bindings: [{ mouseButton: ToolEnums.MouseBindings.Wheel }],
	});
	toolGroup?.addViewport(id, engine.id);

	let imageIds: string[] = [];
	let refining = false;

	function emit(): void {
		const voi = viewport.getProperties().voiRange;
		const lower = voi?.lower ?? null;
		const upper = voi?.upper ?? null;
		callbacks.onFrame({
			index: viewport.getCurrentImageIdIndex(),
			count: imageIds.length,
			refining,
			window:
				lower !== null && upper !== null
					? {
							width: Math.round(upper - lower),
							center: Math.round((upper + lower) / 2),
						}
					: null,
			zoom: viewport.getZoom?.() ?? null,
		});
	}

	const onNewImage = (): void => emit();
	const onRendered = (event: Event): void => {
		const detail = (
			event as CustomEvent<{ viewportId?: string; imageQualityStatus?: number }>
		).detail;
		if (detail?.viewportId && detail.viewportId !== id) return;
		const status = detail?.imageQualityStatus;
		refining =
			status !== undefined && status < Enums.ImageQualityStatus.FULL_RESOLUTION;
		emit();
	};
	const onFailed = (event: Event): void => {
		const detail = (event as CustomEvent<{ imageId?: string; error?: unknown }>)
			.detail;
		if (detail?.imageId && !imageIds.includes(detail.imageId)) return;
		callbacks.onFrameError(detail?.error, detail?.imageId ?? '');
	};
	element.addEventListener(Enums.Events.STACK_NEW_IMAGE, onNewImage);
	element.addEventListener(Enums.Events.IMAGE_RENDERED, onRendered);
	element.addEventListener(Enums.Events.VOI_MODIFIED, onNewImage);
	eventTarget.addEventListener(Enums.Events.IMAGE_LOAD_FAILED, onFailed);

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
			element.removeEventListener(Enums.Events.STACK_NEW_IMAGE, onNewImage);
			element.removeEventListener(Enums.Events.IMAGE_RENDERED, onRendered);
			element.removeEventListener(Enums.Events.VOI_MODIFIED, onNewImage);
			eventTarget.removeEventListener(Enums.Events.IMAGE_LOAD_FAILED, onFailed);
			toolUtilities.stackPrefetch?.disable(element);
			ToolGroupManager.destroyToolGroup(`${id}-tools`);
			engine.destroy();
		},
	};
}
