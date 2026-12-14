import {
	type KeyboardEvent,
	useEffect,
	useMemo,
	useRef,
	useState,
} from 'react';
import { absoluteRoot } from './dicomweb';
import { registerSession } from './engine';
import { ErrorCard } from './error-card';
import { keyAction } from './keys';
import { type AnnotationLike, toMeasurement } from './measurements';
import { resolveMessages } from './messages';
import { presetsFor } from './presets';
import { MEASURE_TOOLS, type ReadingTool } from './reading-tools';
import { SliceRow } from './slice-row';
import { StudyPanel } from './study-panel';
import { createTicketSession } from './ticket';
import { Toolbar } from './toolbar';
import type { DicomViewerProps, ViewerMeasurement } from './types';
import { useRecovery } from './use-recovery';
import { useSeriesLoader } from './use-series-loader';

/** The viewer. Import it through the package root, which loads this file on demand. */
export default function DicomViewerView(props: DicomViewerProps) {
	const { dicomWebRoot, getTicket, studies, readOnly = false, header } = props;
	const messages = useMemo(
		() => resolveMessages(props.messages),
		[props.messages],
	);

	const getTicketRef = useRef(getTicket);
	getTicketRef.current = getTicket;
	const onKeyImageRef = useRef(props.onKeyImage);
	onKeyImageRef.current = props.onKeyImage;

	const root = useMemo(() => absoluteRoot(dicomWebRoot), [dicomWebRoot]);
	const session = useMemo(
		() => createTicketSession((request) => getTicketRef.current(request)),
		[],
	);
	useEffect(() => registerSession(root, session), [root, session]);

	const currentStudy =
		studies.find((study) => study.current)?.studyInstanceUid ??
		studies[0]?.studyInstanceUid;
	const [activeStudy, setActiveStudy] = useState<string | undefined>(
		currentStudy,
	);
	useEffect(() => {
		setActiveStudy(currentStudy);
	}, [currentStudy]);
	const onMeasurementsRef = useRef(props.onMeasurementsChange);
	onMeasurementsRef.current = props.onMeasurementsChange;
	const [tool, setTool] = useState<ReadingTool>('scroll');
	const [measures, setMeasures] = useState<readonly ViewerMeasurement[]>([]);
	const toolRef = useRef(tool);
	toolRef.current = tool;
	const readOnlyRef = useRef(readOnly);
	readOnlyRef.current = readOnly;
	const [keyImages, setKeyImages] = useState<ReadonlySet<string>>(new Set());

	const canvasRef = useRef<HTMLDivElement>(null);
	const recoverRef = useRef<ReturnType<typeof useRecovery> | null>(null);
	const loader = useSeriesLoader({
		session,
		root,
		studyUid: activeStudy,
		canvasRef,
		onError: props.onError,
		onController: (controller) => {
			controller.tools.setReadOnly(readOnlyRef.current);
			controller.tools.select(toolRef.current);
		},
		onAnnotations: (annotations: AnnotationLike[], summary, loaded) => {
			const context = {
				studyInstanceUid: summary.studyInstanceUid,
				seriesInstanceUid: summary.seriesInstanceUid,
				images: loaded.images,
			};
			const next = annotations.flatMap((item) => {
				const measurement = toMeasurement(item, context);
				return measurement ? [measurement] : [];
			});
			setMeasures(next);
			onMeasurementsRef.current?.(next);
		},
		onFrameError: (raw, imageId, signal) =>
			void recoverRef.current?.(raw, imageId, signal),
	});
	recoverRef.current = useRecovery(session, loader.controllerRef, loader.fail);
	const { frame, loading, error, series, controllerRef, loadedRef } = loader;

	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
		const controller = controllerRef.current;
		const action = controller ? keyAction(event) : null;
		if (!controller || !action) return;
		event.preventDefault();
		switch (action.type) {
			case 'scroll':
				controller.scrollBy(action.delta);
				break;
			case 'scrollTo':
				controller.scrollTo(action.to === 'first' ? 0 : controller.count - 1);
				break;
			case 'cine':
				controller.cine.toggle();
				break;
			case 'stop':
				controller.cine.stop();
				break;
			case 'pan':
				controller.tools.panBy(action.dx, action.dy);
				break;
			case 'zoom':
				controller.tools.zoomBy(action.factor);
				break;
			case 'window':
				controller.tools.windowBy(action.width, action.center);
				break;
		}
	};

	function pickTool(next: ReadingTool): void {
		setTool(next);
		controllerRef.current?.tools.select(next);
	}

	// A host that flips read-only keeps the viewer and its tools in step.
	useEffect(() => {
		controllerRef.current?.tools.setReadOnly(readOnly);
		if (readOnly)
			setTool((now) =>
				MEASURE_TOOLS.includes(now) ? 'scroll' : now,
			);
	}, [readOnly, controllerRef, loader.activeSeries]);

	// The measurements belong to the series on screen.
	useEffect(() => {
		return () => {
			setMeasures([]);
			onMeasurementsRef.current?.([]);
		};
	}, [loader.activeSeries]);

	const current = loadedRef.current?.images[frame.index];
	const keyId = current ? `${current.sopInstanceUid}/${current.frame}` : '';

	function markKeyImage(): void {
		if (!current || !series) return;
		setKeyImages((previous) => new Set(previous).add(keyId));
		onKeyImageRef.current?.({
			studyInstanceUid: series.studyInstanceUid,
			seriesInstanceUid: series.seriesInstanceUid,
			sopInstanceUid: current.sopInstanceUid,
			frame: current.frame,
		});
	}

	return (
		<div
			className={props.className ? `dv ${props.className}` : 'dv'}
			data-read-only={readOnly || undefined}
		>
			{header ? <div className="dv-header">{header}</div> : null}
			<div className="dv-body">
				<StudyPanel
					messages={messages}
					seriesList={loader.seriesList}
					activeSeries={loader.activeSeries}
					onSeries={loader.setActiveSeries}
					studies={studies}
					currentStudy={currentStudy}
					activeStudy={activeStudy}
					onStudy={setActiveStudy}
					pending={loading || error !== null}
				/>

				<div className="dv-main">
					<Toolbar
						messages={messages}
						tool={tool}
						onTool={pickTool}
						readOnly={readOnly}
						presets={presetsFor(series?.modality)}
						window={frame.window}
						onPreset={(preset) =>
							controllerRef.current?.tools.windowTo(preset.width, preset.center)
						}
						invert={frame.invert}
						onInvert={() => controllerRef.current?.tools.toggleInvert()}
						onReset={() => controllerRef.current?.tools.reset()}
						onClearMeasures={() => controllerRef.current?.tools.clearMeasures()}
						hasMeasures={measures.length > 0}
						disabled={frame.count === 0}
					/>

					<div className="dv-screen">
						<div
							ref={canvasRef}
							className="dv-canvas"
							role="application"
							// biome-ignore lint/a11y/noNoninteractiveTabindex: the viewport is a focusable application region for keyboard scrolling
							tabIndex={0}
							aria-label={messages.viewport}
							aria-roledescription={messages.viewport}
							onKeyDown={onKeyDown}
							onContextMenu={(event) => event.preventDefault()}
						/>
						{readOnly ? (
							<span className="dv-badge dv-badge--screen">
								{messages.readOnly}
							</span>
						) : null}
						{loading ? (
							<div
								className="dv-progress"
								role="progressbar"
								aria-label={messages.loading}
							/>
						) : null}
						{frame.refining && !error ? (
							<span className="dv-refining">{messages.lowQuality}</span>
						) : null}
						{series ? (
							<p className="dv-overlay dv-overlay--tl">
								{series.description || series.modality}
							</p>
						) : null}
						{frame.count > 0 ? (
							<p className="dv-overlay dv-overlay--tr">
								{messages.image} {frame.index + 1} / {frame.count}
							</p>
						) : null}
						{frame.window ? (
							<p className="dv-overlay dv-overlay--bl">
								W {frame.window.width} L {frame.window.center}
							</p>
						) : null}
						{error ? (
							<ErrorCard
								error={error}
								messages={messages}
								onRetry={loader.retry}
							/>
						) : null}
					</div>

					<SliceRow
						messages={messages}
						index={frame.index}
						count={frame.count}
						onScrollTo={(index) => controllerRef.current?.scrollTo(index)}
						playing={frame.playing}
						onTogglePlay={() => controllerRef.current?.cine.toggle()}
						keyImage={
							readOnly
								? undefined
								: {
										marked: keyImages.has(keyId),
										disabled: !current,
										onMark: markKeyImage,
									}
						}
					/>
				</div>
			</div>
		</div>
	);
}
