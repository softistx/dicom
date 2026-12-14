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
import { ScrollIcon } from './icons';
import { resolveMessages } from './messages';
import { SliceRow } from './slice-row';
import { StudyPanel } from './study-panel';
import { createTicketSession } from './ticket';
import type { DicomViewerProps } from './types';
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
	const [keyImages, setKeyImages] = useState<ReadonlySet<string>>(new Set());

	const canvasRef = useRef<HTMLDivElement>(null);
	const recoverRef = useRef<ReturnType<typeof useRecovery> | null>(null);
	const loader = useSeriesLoader({
		session,
		root,
		studyUid: activeStudy,
		canvasRef,
		onError: props.onError,
		onFrameError: (raw, imageId, signal) =>
			void recoverRef.current?.(raw, imageId, signal),
	});
	recoverRef.current = useRecovery(session, loader.controllerRef, loader.fail);
	const { frame, loading, error, series, controllerRef, loadedRef } = loader;

	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
		const controller = controllerRef.current;
		if (!controller || event.altKey || event.ctrlKey || event.metaKey) return;
		const handled = (() => {
			switch (event.key) {
				case 'ArrowUp':
				case 'ArrowLeft':
					controller.scrollBy(-1);
					return true;
				case 'ArrowDown':
				case 'ArrowRight':
					controller.scrollBy(1);
					return true;
				case 'Home':
					controller.scrollTo(0);
					return true;
				case 'End':
					controller.scrollTo(controller.count - 1);
					return true;
				default:
					return false;
			}
		})();
		if (handled) event.preventDefault();
	};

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
					<div
						className="dv-toolbar"
						role="toolbar"
						aria-label={messages.tools}
					>
						<button type="button" className="dv-btn" aria-pressed="true">
							<ScrollIcon />
							<span className="dv-btn-label">{messages.scroll}</span>
						</button>
						{readOnly ? (
							<span className="dv-badge">{messages.readOnly}</span>
						) : null}
					</div>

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
