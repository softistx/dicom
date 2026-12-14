import {
	type RefObject,
	useCallback,
	useEffect,
	useRef,
	useState,
} from 'react';
import {
	fetchSeries,
	fetchSeriesImages,
	type LoadedSeries,
	type SeriesSummary,
} from './dicomweb';
import { toViewerError } from './errors';
import type { AnnotationLike } from './measurements';
import {
	canReformat,
	createMprController,
	MPR_PLANES,
	type MprElements,
	type MprPlane,
} from './mpr';
import {
	createStackController,
	type FrameState,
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

interface SeriesLoaderOptions {
	session: TicketSession;
	root: string;
	studyUid: string | undefined;
	canvasRef: RefObject<HTMLDivElement | null>;
	/** The loader stays idle when false (the second pane of a comparison, off). */
	enabled?: boolean | undefined;
	/** `mpr` shows the series as three planes in `planeRefs` instead of a stack in `canvasRef`. */
	mode?: 'stack' | 'mpr' | undefined;
	planeRefs?: Record<MprPlane, RefObject<HTMLDivElement | null>> | undefined;
	/** The second pane of a comparison: it leaves the first pane's cache and measurements alone. */
	secondary?: boolean | undefined;
	/** The series to open first in the study: the closest match to this one. */
	prefer?: Pick<SeriesSummary, 'modality' | 'description'> | undefined;
	/** A frame failed; `signal` aborts with the series that was loading. */
	onFrameError(raw: unknown, imageId: string, signal: AbortSignal): void;
	onError?: ((error: ViewerError) => void) | undefined;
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

/** The series that matches the preferred one by modality, then description; else the first. */
function closest(
	list: SeriesSummary[],
	prefer: Pick<SeriesSummary, 'modality' | 'description'> | undefined,
): SeriesSummary | undefined {
	if (!prefer) return list[0];
	return (
		list.find(
			(item) =>
				item.modality === prefer.modality &&
				item.description === prefer.description,
		) ??
		list.find((item) => item.modality === prefer.modality) ??
		list[0]
	);
}

function readPlanes(
	refs: Record<MprPlane, RefObject<HTMLDivElement | null>>,
): MprElements | null {
	const out: Partial<MprElements> = {};
	for (const plane of MPR_PLANES) {
		const element = refs[plane].current;
		if (!element) return null;
		out[plane] = element;
	}
	return out as MprElements;
}

/** Loads the series of a study, then the images of the active series into a stack. */
export function useSeriesLoader(options: SeriesLoaderOptions) {
	const { session, root, canvasRef, planeRefs } = options;
	const enabled = options.enabled ?? true;
	const studyUid = enabled ? options.studyUid : undefined;
	const mode = options.mode ?? 'stack';
	const secondary = options.secondary ?? false;
	const preferRef = useRef(options.prefer);
	preferRef.current = options.prefer;
	const onErrorRef = useRef(options.onError);
	onErrorRef.current = options.onError;
	const onAnnotationsRef = useRef(options.onAnnotations);
	onAnnotationsRef.current = options.onAnnotations;
	const onControllerRef = useRef(options.onController);
	onControllerRef.current = options.onController;
	const onFrameErrorRef = useRef(options.onFrameError);
	onFrameErrorRef.current = options.onFrameError;

	const [seriesList, setSeriesList] = useState<SeriesSummary[]>([]);
	const [activeSeries, setActiveSeries] = useState<string | null>(null);
	const [frame, setFrame] = useState<FrameState>(EMPTY_FRAME);
	const [anchors, setAnchors] = useState<readonly LabelAnchor[]>([]);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<ViewerError | null>(null);
	const [attempt, setAttempt] = useState(0);
	const controllerRef = useRef<StackController | null>(null);
	const loadedRef = useRef<LoadedSeries | null>(null);

	const fail = useCallback((raw: unknown) => {
		const next = toViewerError(raw);
		setError(next);
		setLoading(false);
		onErrorRef.current?.(next);
	}, []);

	// The series of the study.
	useEffect(() => {
		if (!studyUid) {
			setSeriesList([]);
			setActiveSeries(null);
			setLoading(false);
			return;
		}
		const abort = new AbortController();
		setSeriesList([]);
		setActiveSeries(null);
		setError(null);
		setLoading(true);
		fetchSeries(session, root, studyUid, abort.signal)
			.then((list) => {
				setSeriesList(list);
				setActiveSeries(
					closest(list, preferRef.current)?.seriesInstanceUid ?? null,
				);
				if (list.length === 0) setLoading(false);
			})
			.catch((raw) => {
				if (!abort.signal.aborted) fail(raw);
			});
		return () => abort.abort();
	}, [studyUid, root, session, attempt, fail]);

	// The images of the active series.
	useEffect(() => {
		const series = seriesList.find(
			(item) => item.seriesInstanceUid === activeSeries,
		);
		const element = canvasRef.current;
		const planes: MprElements | null =
			mode === 'mpr' && canReformat(series) && planeRefs
				? readPlanes(planeRefs)
				: null;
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
				const callbacks = {
					onFrame: (state: FrameState) => {
						setFrame(state);
						if (state.index >= 0 && !state.refining) setLoading(false);
					},
					onAnchors: setAnchors,
					onAnnotations: (annotations: AnnotationLike[]) =>
						onAnnotationsRef.current?.(annotations, series, loaded),
					onFrameError: (raw: unknown, imageId: string) =>
						onFrameErrorRef.current(raw, imageId, abort.signal),
				};
				controller = planes
					? await createMprController(planes, callbacks)
					: await createStackController(element as HTMLDivElement, callbacks, {
							secondary,
						});
				if (abort.signal.aborted) {
					controller.destroy();
					return;
				}
				controllerRef.current = controller;
				onControllerRef.current?.(controller);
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
	]);

	const series = seriesList.find(
		(item) => item.seriesInstanceUid === activeSeries,
	);
	return {
		seriesList,
		activeSeries,
		setActiveSeries,
		series,
		frame,
		anchors,
		loading,
		error,
		retry: () => setAttempt((count) => count + 1),
		fail,
		controllerRef,
		loadedRef,
	};
}
