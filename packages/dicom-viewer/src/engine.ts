import {
	cornerstoneStreamingImageVolumeLoader,
	init as initCore,
	utilities,
	volumeLoader,
} from '@cornerstonejs/core';
import dicomImageLoader from '@cornerstonejs/dicom-image-loader';
import { init as initTools } from '@cornerstonejs/tools';
import { registerReadingTools } from './reading-tools';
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
		volumeLoader.registerVolumeLoader(
			'cornerstoneStreamingImageVolume',
			cornerstoneStreamingImageVolumeLoader as unknown as Parameters<
				typeof volumeLoader.registerVolumeLoader
			>[1],
		);
		registerReadingTools();
	})();
	return initialised;
}

/**
 * Resizes the engine's canvases when their elements change size (a layout switch, a
 * panel folding); without it the old canvas is stretched into the new box.
 */
export function watchResize(
	elements: readonly HTMLElement[],
	engine: { resize(immediate?: boolean, keepCamera?: boolean): void },
): () => void {
	let frame = 0;
	const observer = new ResizeObserver(() => {
		cancelAnimationFrame(frame);
		frame = requestAnimationFrame(() => engine.resize(true, true));
	});
	for (const element of elements) observer.observe(element);
	return () => {
		cancelAnimationFrame(frame);
		observer.disconnect();
	};
}
