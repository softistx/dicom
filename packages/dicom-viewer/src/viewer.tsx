import { SelectField } from '@softistx/material/components';
import {
	createRef,
	type KeyboardEvent,
	type RefObject,
	useEffect,
	useMemo,
	useRef,
	useState,
} from 'react';
import { absoluteRoot } from './dicomweb';
import { registerSession } from './engine';
import { formatMeasurement } from './format-measure';
import { keyImageOf } from './key-image';
import { keyAction } from './keys';
import { type AnnotationLike, toMeasurement } from './measurements';
import { resolveMessages } from './messages';
import { canReformat } from './mpr';
import { MprPlanes } from './mpr-planes';
import { presetsFor } from './presets';
import { MEASURE_TOOLS, type ReadingTool } from './reading-tools';
import { SliceRow } from './slice-row';
import type { StackController } from './stack';
import { StudyPanel } from './study-panel';
import { createTicketSession } from './ticket';
import { Toolbar } from './toolbar';
import type { DicomViewerProps, ViewerMeasurement } from './types';
import { useCompareSync } from './use-compare-sync';
import { useRecovery } from './use-recovery';
import { useSeriesLoader } from './use-series-loader';
import { ViewScreen } from './view-screen';

type Layout = 'stack' | 'mpr' | 'compare';

/** A key image the reader marked: kept so the panel can list and revisit it. */
interface KeyEntry {
	id: string;
	seriesInstanceUid: string;
	/** 0-based position in the stack. */
	index: number;
	image: Blob;
	window?: { width: number; center: number };
}

/** The viewer. Import it through the package root, which loads this file on demand. */
export default function DicomViewerView(props: DicomViewerProps) {
	const {
		dicomWebRoot,
		getTicket,
		studies,
		readOnly = false,
		header,
		chrome,
	} = props;
	const dark = chrome === 'dark';
	const rootRef = useRef<HTMLDivElement>(null);
	const [phone, setPhone] = useState(false);
	const [studiesOpen, setStudiesOpen] = useState(false);
	useEffect(() => {
		const element = rootRef.current;
		if (!element || typeof ResizeObserver === 'undefined') return;
		const observer = new ResizeObserver(([entry]) => {
			if (entry) setPhone(entry.contentRect.width <= 480);
		});
		observer.observe(element);
		return () => observer.disconnect();
	}, []);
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
	const [keyImages, setKeyImages] = useState<readonly KeyEntry[]>([]);

	const mprEnabled = props.mpr ?? !readOnly;
	const compareEnabled = props.compare ?? !readOnly;
	const [layout, setLayout] = useState<Layout>('stack');
	const [sync, setSync] = useState(true);
	const [priorUid, setPriorUid] = useState<string | undefined>();
	const priors = studies.filter(
		(study) => study.studyInstanceUid !== activeStudy,
	);
	const partner =
		priors.find((study) => study.studyInstanceUid === priorUid) ?? priors[0];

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
		studyUid: activeStudy,
		canvasRef,
		mode: layout === 'mpr' ? 'mpr' : 'stack',
		planeRefs,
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
	const labels = useMemo(
		() =>
			loader.anchors.flatMap((anchor) => {
				const measure = measures.find((item) => item.id === anchor.id);
				return measure ? [{ ...anchor, text: formatMeasurement(measure) }] : [];
			}),
		[loader.anchors, measures],
	);

	const comparing = layout === 'compare' && partner !== undefined;
	const prior = useSeriesLoader({
		session,
		root,
		studyUid: partner?.studyInstanceUid,
		canvasRef: priorCanvasRef,
		enabled: comparing,
		secondary: true,
		prefer: series,
		onError: props.onError,
		onController: (controller) => {
			controller.tools.setReadOnly(true);
			controller.tools.select(
				MEASURE_TOOLS.includes(toolRef.current) ? 'scroll' : toolRef.current,
			);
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
		comparing && sync,
		{ frame, controllerRef },
		{ frame: prior.frame, controllerRef: prior.controllerRef },
	);

	const reformat = canReformat(series);
	const mprOn = layout === 'mpr' && reformat;
	// A layout the series or the study cannot serve falls back to the stack.
	useEffect(() => {
		if (layout === 'mpr' && series && !reformat) setLayout('stack');
		if (layout === 'compare' && !partner) setLayout('stack');
	}, [layout, series, reformat, partner]);

	const makeKeyDown =
		(ref: RefObject<StackController | null>) =>
		(event: KeyboardEvent<HTMLDivElement>): void => {
			const controller = ref.current;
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
	const onKeyDown = makeKeyDown(controllerRef);
	const onPriorKeyDown = makeKeyDown(prior.controllerRef);

	function pickTool(next: ReadingTool): void {
		setTool(next);
		controllerRef.current?.tools.select(next);
		prior.controllerRef.current?.tools.select(
			MEASURE_TOOLS.includes(next) ? 'scroll' : next,
		);
	}

	function pickLayout(next: Layout): void {
		setLayout((now) => (now === next ? 'stack' : next));
	}

	// A host that flips read-only keeps the viewer and its tools in step.
	useEffect(() => {
		controllerRef.current?.tools.setReadOnly(readOnly);
		if (readOnly)
			setTool((now) => (MEASURE_TOOLS.includes(now) ? 'scroll' : now));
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

	const [capturing, setCapturing] = useState(false);
	async function markKeyImage(): Promise<void> {
		const controller = controllerRef.current;
		if (!current || !series || !controller || capturing) return;
		const win = frame.window;
		setCapturing(true);
		try {
			const image = await controller.capture(
				labels.map(({ text, x, y }) => ({ text, x, y })),
			);
			setKeyImages((previous) => [
				...previous.filter((entry) => entry.id !== keyId),
				{
					id: keyId,
					seriesInstanceUid: series.seriesInstanceUid,
					index: frame.index,
					image,
					...(win ? { window: win } : {}),
				},
			]);
			onKeyImageRef.current?.(
				keyImageOf(
					{
						studyInstanceUid: series.studyInstanceUid,
						seriesInstanceUid: series.seriesInstanceUid,
						sopInstanceUid: current.sopInstanceUid,
						frame: current.frame,
					},
					win,
					image,
				),
			);
		} catch {
			props.onError?.({ code: 'unknown', message: messages.keyImageFailed });
		} finally {
			setCapturing(false);
		}
	}

	const [downloading, setDownloading] = useState(false);
	const { onRequestDownload } = props;
	async function download(): Promise<void> {
		if (!onRequestDownload || !activeStudy || downloading) return;
		setDownloading(true);
		try {
			await onRequestDownload(activeStudy);
		} catch {
			props.onError?.({ code: 'unknown', message: messages.downloadFailed });
		} finally {
			setDownloading(false);
		}
	}

	function imageOf(measurement: ViewerMeasurement): number | null {
		const at = loadedRef.current?.images.findIndex(
			(image) =>
				image.sopInstanceUid === measurement.sopInstanceUid &&
				image.frame === measurement.frame,
		);
		return at === undefined || at < 0 ? null : at + 1;
	}

	const modes = {
		...(mprEnabled
			? {
					mpr: {
						on: mprOn,
						unavailable: !series
							? messages.loading
							: reformat
								? null
								: messages.mprUnavailable,
						onToggle: () => pickLayout('mpr'),
					},
				}
			: {}),
		...(compareEnabled
			? {
					compare: {
						on: comparing,
						unavailable: !series
							? messages.loading
							: partner
								? null
								: messages.compareUnavailable,
						onToggle: () => pickLayout('compare'),
					},
					sync: comparing
						? {
								on: sync,
								unavailable: null,
								onToggle: () => setSync((now) => !now),
							}
						: undefined,
				}
			: {}),
	};

	const mainScreen = (
		<ViewScreen
			messages={messages}
			canvasRef={canvasRef}
			hideCanvas={mprOn}
			label={messages.viewport}
			onKeyDown={onKeyDown}
			series={series}
			frame={frame}
			labels={labels}
			loading={loading}
			error={error}
			onRetry={loader.retry}
			readOnly={readOnly}
			onOpenStudies={() => setStudiesOpen(true)}
			planes={
				mprOn ? (
					<MprPlanes
						messages={messages}
						refs={planeRefs}
						index={frame.index}
						count={frame.count}
						onKeyDown={onKeyDown}
					/>
				) : undefined
			}
		/>
	);

	return (
		<div
			ref={rootRef}
			className={['dv', dark ? 'dark' : '', props.className ?? '']
				.filter(Boolean)
				.join(' ')}
			data-theme={dark ? 'dark' : undefined}
			data-chrome={dark ? 'dark' : undefined}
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
					loading={loading}
					open={studiesOpen}
					onOpenChange={setStudiesOpen}
					dark={dark}
					measures={
						readOnly
							? undefined
							: {
									items: measures,
									imageOf,
									onShow: (item) => {
										const at = imageOf(item);
										if (at !== null) controllerRef.current?.scrollTo(at - 1);
									},
									onDelete: (item) =>
										controllerRef.current?.tools.removeMeasure(item.id),
								}
					}
					keys={
						readOnly || !props.onKeyImage
							? undefined
							: {
									items: keyImages.filter(
										(entry) =>
											entry.seriesInstanceUid === series?.seriesInstanceUid,
									),
									onShow: (entry) =>
										controllerRef.current?.scrollTo(entry.index),
								}
					}
					compare={
						compareEnabled
							? {
									prior: partner?.studyInstanceUid,
									active: comparing,
									onCompare: (uid) => {
										setPriorUid(uid);
										setLayout('compare');
									},
								}
							: undefined
					}
				/>

				<div className="dv-main">
					<div className="dv-bar">
						<Toolbar
							messages={messages}
							tool={tool}
							onTool={pickTool}
							readOnly={readOnly}
							presets={presetsFor(series?.modality)}
							window={frame.window}
							onPreset={(preset) =>
								controllerRef.current?.tools.windowTo(
									preset.width,
									preset.center,
								)
							}
							invert={frame.invert}
							onInvert={() => controllerRef.current?.tools.toggleInvert()}
							onReset={() => controllerRef.current?.tools.reset()}
							onClearMeasures={() =>
								controllerRef.current?.tools.clearMeasures()
							}
							hasMeasures={measures.length > 0}
							disabled={frame.count === 0}
							modes={modes}
							phone={phone}
							cine={{
								playing: frame.playing,
								onToggle: () => controllerRef.current?.cine.toggle(),
							}}
							keyImage={
								readOnly || !props.onKeyImage
									? undefined
									: {
											marked: keyImages.some((entry) => entry.id === keyId),
											disabled: !current || capturing,
											onMark: () => void markKeyImage(),
										}
							}
							download={
								onRequestDownload
									? { busy: downloading, onDownload: () => void download() }
									: undefined
							}
						/>
					</div>

					<div
						className="dv-stage"
						data-layout={comparing ? 'compare' : 'solo'}
					>
						<div
							className="dv-views"
							data-layout={comparing ? 'compare' : 'solo'}
						>
							<div className={comparing ? 'dv-pane' : 'dv-solo'}>
								{comparing ? (
									<div className="dv-pane-head">
										<span className="dv-pane-title">
											{studies.find(
												(study) => study.studyInstanceUid === activeStudy,
											)?.label ?? messages.studies}
										</span>
									</div>
								) : null}
								{mainScreen}
							</div>
							{comparing ? (
								<div className="dv-pane">
									<div className="dv-pane-head">
										{priors.length > 1 ? (
											<SelectField
												className="dv-prior"
												size="sm"
												aria-label={messages.priorStudy}
												value={partner?.studyInstanceUid}
												options={priors.map((study) => ({
													value: study.studyInstanceUid,
													label: study.label ?? study.studyInstanceUid,
												}))}
												onValueChange={setPriorUid}
											/>
										) : (
											<span className="dv-pane-title">
												{partner?.label ?? messages.priorStudy}
											</span>
										)}
									</div>
									<ViewScreen
										messages={messages}
										canvasRef={priorCanvasRef}
										label={messages.priorStudy}
										onKeyDown={onPriorKeyDown}
										series={prior.series}
										frame={prior.frame}
										loading={prior.loading}
										error={prior.error}
										onRetry={prior.retry}
										readOnly
										pane
									/>
								</div>
							) : null}
						</div>

						<SliceRow
							messages={messages}
							index={frame.index}
							count={frame.count}
							onScrollTo={(index) => controllerRef.current?.scrollTo(index)}
						/>
					</div>
				</div>
			</div>
		</div>
	);
}
