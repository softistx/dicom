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
	createStackController,
	type FrameState,
	type StackController,
} from './stack';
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

/** Loads the series of a study, then the images of the active series into a stack. */
export function useSeriesLoader(options: SeriesLoaderOptions) {
	const { session, root, studyUid, canvasRef } = options;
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
		if (!studyUid) return;
		const abort = new AbortController();
		setSeriesList([]);
		setActiveSeries(null);
		setError(null);
		setLoading(true);
		fetchSeries(session, root, studyUid, abort.signal)
			.then((list) => {
				setSeriesList(list);
				setActiveSeries(list[0]?.seriesInstanceUid ?? null);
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
		if (!series || !element) return;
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
				controller = await createStackController(element, {
					onFrame: (state) => {
						setFrame(state);
						if (state.index >= 0 && !state.refining) setLoading(false);
					},
					onAnnotations: (annotations) =>
						onAnnotationsRef.current?.(annotations, series, loaded),
					onFrameError: (raw, imageId) =>
						onFrameErrorRef.current(raw, imageId, abort.signal),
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
	}, [seriesList, activeSeries, root, session, fail, attempt, canvasRef]);

	const series = seriesList.find(
		(item) => item.seriesInstanceUid === activeSeries,
	);
	return {
		seriesList,
		activeSeries,
		setActiveSeries,
		series,
		frame,
		loading,
		error,
		retry: () => setAttempt((count) => count + 1),
		fail,
		controllerRef,
		loadedRef,
	};
}
