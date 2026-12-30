import { Enums, RenderingEngine, type Types } from '@cornerstonejs/core';
import {
	annotation,
	ToolGroupManager,
	utilities as toolUtilities,
} from '@cornerstonejs/tools';
import { type CaptureLabel, captureRendered } from './capture';
import { type Cine, createCine } from './cine';
import type { LoadedSeries } from './dicomweb';
import { initEngine } from './engine';
import { createReadingTools, type ReadingTools } from './reading-tools';
import { readFrame, type StackCallbacks } from './stack-events';
import { createStackImages } from './stack-images';
import { watchStack } from './stack-watchers';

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

/** A rendering engine holding one stack viewport on the element. */
function createStackViewport(id: string, element: HTMLDivElement) {
	const engine = new RenderingEngine(`${id}-engine`);
	engine.enableElement({
		viewportId: id,
		element,
		type: Enums.ViewportType.STACK,
	});
	return { engine, viewport: engine.getViewport(id) as Types.IStackViewport };
}

export async function createStackController(
	element: HTMLDivElement,
	callbacks: StackCallbacks,
	options: StackOptions = {},
): Promise<StackController> {
	await initEngine();
	counter += 1;
	const id = `dicom-viewer-${counter}`;
	const { engine, viewport } = createStackViewport(id, element);

	const toolGroup = ToolGroupManager.createToolGroup(`${id}-tools`);
	if (!toolGroup) throw new Error('The tool group could not be created');
	const tools = createReadingTools(toolGroup, viewport, element, () => emit());
	toolGroup.addViewport(id, engine.id);

	let refining = false;
	let cine: Cine | null = null;
	const images = createStackImages({
		viewport,
		element,
		secondary: options.secondary,
		changed: () => emit(),
	});
	const emit = (): void =>
		callbacks.onFrame(
			readFrame(viewport, images.count, refining, cine?.playing ?? false),
		);
	cine = createCine(() => {
		const last = images.count - 1;
		images.scrollTo(
			viewport.getCurrentImageIdIndex() >= last
				? 0
				: viewport.getCurrentImageIdIndex() + 1,
		);
	}, emit);
	const unwatch = watchStack({
		element,
		engine,
		viewport,
		viewportId: id,
		knows: images.has,
		refresh(next) {
			if (next !== undefined) refining = next;
			emit();
		},
		callbacks,
	});

	return {
		show: images.show,
		scrollTo: images.scrollTo,
		capture: (labels) => captureRendered(viewport, element, labels),
		tools,
		cine,
		scrollBy(delta) {
			images.scrollTo(viewport.getCurrentImageIdIndex() + delta);
		},
		reload: images.reload,
		get index() {
			return viewport.getCurrentImageIdIndex();
		},
		get count() {
			return images.count;
		},
		destroy() {
			cine.stop();
			unwatch();
			if (!options.secondary) annotation.state.removeAllAnnotations();
			toolUtilities.stackPrefetch?.disable(element);
			ToolGroupManager.destroyToolGroup(`${id}-tools`);
			engine.destroy();
		},
	};
}
