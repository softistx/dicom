import type { RenderingEngine, Types } from '@cornerstonejs/core';
import { watchResize } from './engine';
import {
	listen,
	type StackCallbacks,
	watchAnchors,
	watchAnnotations,
} from './stack-events';

interface StackWatchOptions {
	element: HTMLDivElement;
	engine: RenderingEngine;
	viewport: Types.IStackViewport;
	viewportId: string;
	/** True for an image of the series on screen. */
	knows(imageId: string): boolean;
	/** The image on screen changed; `refining` when its quality did. */
	refresh(refining?: boolean): void;
	callbacks: StackCallbacks;
}

/** Follows what happens to a stack viewport. Returns the function that stops following. */
export function watchStack(options: StackWatchOptions): () => void {
	const { element, viewport, callbacks, knows } = options;
	const unwatch = watchAnnotations((annotations) =>
		callbacks.onAnnotations?.(
			annotations.filter((item) =>
				knows(item.metadata?.referencedImageId ?? ''),
			),
		),
	);
	const unresize = watchResize([element], options.engine);
	const unanchor = watchAnchors(element, viewport, (anchors) =>
		callbacks.onAnchors?.(anchors),
	);
	const unlisten = listen(element, {
		viewportId: options.viewportId,
		knows,
		refresh: options.refresh,
		failed: callbacks.onFrameError,
	});
	return () => {
		unwatch();
		unanchor();
		unresize();
		unlisten();
	};
}
