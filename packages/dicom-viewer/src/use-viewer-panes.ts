import { createRef, type RefObject, useMemo, useRef } from 'react';
import type { LoadedSeries, SeriesSummary } from './dicomweb';
import type { AnnotationLike } from './measurements';
import type { ReadingTool } from './reading-tools';
import type { TicketSession } from './ticket';
import type { DicomViewerProps } from './types';
import { useCompareSync } from './use-compare-sync';
import { withoutMeasure } from './use-reading-tool';
import { useRecovery } from './use-recovery';
import { useSeriesLoader } from './use-series-loader';

interface ViewerPanesOptions {
	session: TicketSession;
	root: string;
	studyUid: string | undefined;
	/** The study of the second pane. */
	priorUid: string | undefined;
	/** The second pane is on screen. */
	comparing: boolean;
	sync: boolean;
	mode: 'stack' | 'mpr';
	toolRef: RefObject<ReadingTool>;
	readOnlyRef: RefObject<boolean>;
	onError: DicomViewerProps['onError'];
	onAnnotations(
		annotations: AnnotationLike[],
		series: SeriesSummary,
		loaded: LoadedSeries,
	): void;
}

/** The two panes of the viewer: the study on screen and the prior compared with it. */
export function useViewerPanes(options: ViewerPanesOptions) {
	const { session, root, comparing, toolRef, readOnlyRef } = options;
	const canvasRef = useRef<HTMLDivElement>(null);
	const priorCanvasRef = useRef<HTMLDivElement>(null);
	const planeRefs = useMemo(
		() => ({
			axial: createRef<HTMLDivElement>(),
			coronal: createRef<HTMLDivElement>(),
			sagittal: createRef<HTMLDivElement>(),
		}),
		[],
	);
	const recoverRef = useRef<ReturnType<typeof useRecovery> | null>(null);
	const priorRecoverRef = useRef<ReturnType<typeof useRecovery> | null>(null);
	const loader = useSeriesLoader({
		session,
		root,
		studyUid: options.studyUid,
		canvasRef,
		mode: options.mode,
		planeRefs,
		onError: options.onError,
		onController: (controller) => {
			controller.tools.setReadOnly(readOnlyRef.current);
			controller.tools.select(toolRef.current);
		},
		onAnnotations: options.onAnnotations,
		onFrameError: (raw, imageId, signal) =>
			void recoverRef.current?.(raw, imageId, signal),
	});
	recoverRef.current = useRecovery(session, loader.controllerRef, loader.fail);

	const prior = useSeriesLoader({
		session,
		root,
		studyUid: options.priorUid,
		canvasRef: priorCanvasRef,
		enabled: comparing,
		secondary: true,
		prefer: loader.series,
		onError: options.onError,
		onController: (controller) => {
			controller.tools.setReadOnly(true);
			controller.tools.select(withoutMeasure(toolRef.current));
		},
		onFrameError: (raw, imageId, signal) =>
			void priorRecoverRef.current?.(raw, imageId, signal),
	});
	priorRecoverRef.current = useRecovery(
		session,
		prior.controllerRef,
		prior.fail,
	);
	useCompareSync(
		comparing && options.sync,
		{ frame: loader.frame, controllerRef: loader.controllerRef },
		{ frame: prior.frame, controllerRef: prior.controllerRef },
	);

	return { canvasRef, priorCanvasRef, planeRefs, loader, prior };
}
