import { type RefObject, useEffect, useRef, useState } from 'react';
import {
	fetchSeriesImages,
	type LoadedSeries,
	type SeriesSummary,
} from './dicomweb';
import type { AnnotationLike } from './measurements';
import { createMprController } from './mpr';
import {
	canReformat,
	MPR_PLANES,
	type MprElements,
	type MprPlane,
} from './mpr-orientations';
import {
	createStackController,
	type FrameState,
	type StackCallbacks,
	type StackController,
} from './stack';
import type { LabelAnchor } from './stack-events';
import type { TicketSession } from './ticket';
import type { ViewerError } from './types';

const EMPTY_FRAME: FrameState = {
	index: 0,
	count: 0,
	refining: false,
	window: null,
	zoom: null,
	invert: false,
	playing: false,
};

type PlaneRefs = Record<MprPlane, RefObject<HTMLDivElement | null>>;

/** What the host of the images hears about. */
export interface SeriesImagesCallbacks {
	/** A frame failed; `signal` aborts with the series that was loading. */
	onFrameError(raw: unknown, imageId: string, signal: AbortSignal): void;
	/** A controller was created for a series: apply the tool and mode the host chose. */
	onController?: ((controller: StackController) => void) | undefined;
	/** The measurements of the series changed. */
	onAnnotations?:
		| ((
				annotations: AnnotationLike[],
				series: SeriesSummary,
				loaded: LoadedSeries,
		  ) => void)
		| undefined;
}

interface SeriesImagesOptions extends SeriesImagesCallbacks {
	session: TicketSession;
	root: string;
	seriesList: SeriesSummary[];
	activeSeries: string | null;
	/** A retry: the images are loaded again when it changes. */
	attempt: number;
	mode: 'stack' | 'mpr';
	secondary: boolean;
	canvasRef: RefObject<HTMLDivElement | null>;
	planeRefs: PlaneRefs | undefined;
	fail(raw: unknown): void;
	setLoading(loading: boolean): void;
	setError(error: ViewerError | null): void;
}

function readPlanes(refs: PlaneRefs): MprElements | null {
	const out: Partial<MprElements> = {};
	for (const plane of MPR_PLANES) {
		const element = refs[plane].current;
		if (!element) return null;
		out[plane] = element;
	}
	return out as MprElements;
}

/** The plane elements, when the planes are asked for and the series can be reformatted. */
function planesFor(
	mode: 'stack' | 'mpr',
	series: SeriesSummary | undefined,
	refs: PlaneRefs | undefined,
): MprElements | null {
	return mode === 'mpr' && canReformat(series) && refs
		? readPlanes(refs)
		: null;
}

function createController(
	planes: MprElements | null,
	element: HTMLDivElement | null,
	callbacks: StackCallbacks,
	secondary: boolean,
): Promise<StackController> {
	return planes
		? createMprController(planes, callbacks)
		: createStackController(element as HTMLDivElement, callbacks, {
				secondary,
			});
}

/** What a controller says about the series it shows, passed on to the viewer. */
function seriesCallbacks(
	from: {
		series: SeriesSummary;
		loaded: LoadedSeries;
		signal: AbortSignal;
		host: RefObject<SeriesImagesCallbacks>;
	},
	to: {
		setFrame(state: FrameState): void;
		setLoading(loading: boolean): void;
		setAnchors(anchors: readonly LabelAnchor[]): void;
	},
): StackCallbacks {
	return {
		onFrame: (state) => {
			to.setFrame(state);
			if (state.index >= 0 && !state.refining) to.setLoading(false);
		},
		onAnchors: to.setAnchors,
		onAnnotations: (annotations) =>
			from.host.current.onAnnotations?.(annotations, from.series, from.loaded),
		onFrameError: (raw, imageId) =>
			from.host.current.onFrameError(raw, imageId, from.signal),
	};
}

/** Loads the images of the active series into a stack, or into the three planes. */
export function useSeriesImages(options: SeriesImagesOptions) {
	const { session, root, seriesList, activeSeries, attempt, fail } = options;
	const { mode, secondary, canvasRef, planeRefs, setLoading, setError } =
		options;
	const hostRef = useRef<SeriesImagesCallbacks>(options);
	hostRef.current = options;

	const [frame, setFrame] = useState<FrameState>(EMPTY_FRAME);
	const [anchors, setAnchors] = useState<readonly LabelAnchor[]>([]);
	const controllerRef = useRef<StackController | null>(null);
	const loadedRef = useRef<LoadedSeries | null>(null);

	useEffect(() => {
		const series = seriesList.find(
			(item) => item.seriesInstanceUid === activeSeries,
		);
		const element = canvasRef.current;
		const planes = planesFor(mode, series, planeRefs);
		if (!series || (!planes && !element)) return;
		const abort = new AbortController();
		let controller: StackController | null = null;
		setLoading(true);
		setError(null);
		void (async () => {
			try {
				const loaded = await fetchSeriesImages(
					session,
					root,
					series,
					abort.signal,
				);
				if (abort.signal.aborted) return;
				loadedRef.current = loaded;
				const callbacks = seriesCallbacks(
					{ series, loaded, signal: abort.signal, host: hostRef },
					{ setFrame, setLoading, setAnchors },
				);
				controller = await createController(
					planes,
					element,
					callbacks,
					secondary,
				);
				if (abort.signal.aborted) {
					controller.destroy();
					return;
				}
				controllerRef.current = controller;
				hostRef.current.onController?.(controller);
				await controller.show(loaded);
			} catch (raw) {
				if (!abort.signal.aborted) fail(raw);
			}
		})();
		return () => {
			abort.abort();
			controller?.destroy();
			controllerRef.current = null;
			loadedRef.current = null;
		};
	}, [
		seriesList,
		activeSeries,
		root,
		session,
		fail,
		attempt,
		canvasRef,
		planeRefs,
		mode,
		secondary,
		setLoading,
		setError,
	]);

	return { frame, anchors, controllerRef, loadedRef };
}
