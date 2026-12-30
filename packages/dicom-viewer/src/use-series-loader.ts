import { type RefObject, useCallback, useRef, useState } from 'react';
import { toViewerError } from './errors';
import type { MprPlane } from './mpr-orientations';
import type { TicketSession } from './ticket';
import type { ViewerError } from './types';
import {
	type SeriesImagesCallbacks,
	useSeriesImages,
} from './use-series-images';
import { type PreferredSeries, useStudySeries } from './use-study-series';

interface SeriesLoaderOptions extends SeriesImagesCallbacks {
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
	prefer?: PreferredSeries | undefined;
	onError?: ((error: ViewerError) => void) | undefined;
}

/** Loads the series of a study, then the images of the active series into a stack. */
export function useSeriesLoader(options: SeriesLoaderOptions) {
	const { session, root } = options;
	const enabled = options.enabled ?? true;
	const onErrorRef = useRef(options.onError);
	onErrorRef.current = options.onError;
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<ViewerError | null>(null);
	const [attempt, setAttempt] = useState(0);

	const fail = useCallback((raw: unknown) => {
		const next = toViewerError(raw);
		setError(next);
		setLoading(false);
		onErrorRef.current?.(next);
	}, []);

	const { seriesList, activeSeries, setActiveSeries } = useStudySeries({
		session,
		root,
		studyUid: enabled ? options.studyUid : undefined,
		attempt,
		prefer: options.prefer,
		fail,
		setLoading,
		setError,
	});
	const { frame, anchors, controllerRef, loadedRef } = useSeriesImages({
		session,
		root,
		seriesList,
		activeSeries,
		attempt,
		mode: options.mode ?? 'stack',
		secondary: options.secondary ?? false,
		canvasRef: options.canvasRef,
		planeRefs: options.planeRefs,
		fail,
		setLoading,
		setError,
		onFrameError: options.onFrameError,
		onController: options.onController,
		onAnnotations: options.onAnnotations,
	});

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
