import {
	type KeyboardEvent,
	useCallback,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from 'react';
import {
	absoluteRoot,
	DicomWebError,
	errorFromStatus,
	fetchSeries,
	fetchSeriesImages,
	type LoadedSeries,
	type SeriesSummary,
} from './dicomweb';
import {
	createStackController,
	type FrameState,
	registerSession,
	type StackController,
} from './engine';
import {
	AlertIcon,
	ClockIcon,
	LayersIcon,
	ScrollIcon,
	StarIcon,
} from './icons';
import { resolveMessages } from './messages';
import { createTicketSession } from './ticket';
import type { DicomViewerProps, ViewerError, ViewerMessages } from './types';

type Tab = 'series' | 'priors';

function describe(error: ViewerError, messages: ViewerMessages): string {
	switch (error.code) {
		case 'ticket':
			return messages.ticketExpired;
		case 'forbidden':
			return messages.forbidden;
		case 'not-found':
			return messages.notFound;
		case 'network':
			return messages.network;
		case 'decode':
			return messages.decode;
		default:
			return messages.unavailableTitle;
	}
}

function toViewerError(error: unknown): ViewerError {
	if (error instanceof DicomWebError) return error.viewerError;
	return {
		code: 'unknown',
		message: error instanceof Error ? error.message : String(error),
	};
}

function stripTicketUrl(url: string | undefined): string | undefined {
	return url?.replace(/^wadors:/, '');
}

/** The viewer. Import it through the package root, which loads this file on demand. */
export default function DicomViewerView(props: DicomViewerProps) {
	const {
		dicomWebRoot,
		getTicket,
		studies,
		onKeyImage,
		onError,
		readOnly = false,
		header,
		className,
	} = props;
	const messages = useMemo(
		() => resolveMessages(props.messages),
		[props.messages],
	);
	const baseId = useId();

	const getTicketRef = useRef(getTicket);
	getTicketRef.current = getTicket;
	const onErrorRef = useRef(onError);
	onErrorRef.current = onError;
	const onKeyImageRef = useRef(onKeyImage);
	onKeyImageRef.current = onKeyImage;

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
	const [tab, setTab] = useState<Tab>('series');
	const [seriesList, setSeriesList] = useState<SeriesSummary[]>([]);
	const [activeSeries, setActiveSeries] = useState<string | null>(null);
	const [frame, setFrame] = useState<FrameState>({
		index: 0,
		count: 0,
		refining: false,
		window: null,
		zoom: null,
	});
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<ViewerError | null>(null);
	const [attempt, setAttempt] = useState(0);
	const [keyImages, setKeyImages] = useState<ReadonlySet<string>>(new Set());

	const canvasRef = useRef<HTMLDivElement>(null);
	const controllerRef = useRef<StackController | null>(null);
	const loadedRef = useRef<LoadedSeries | null>(null);
	const reloadedAt = useRef(-1);

	useEffect(() => {
		setActiveStudy(currentStudy);
	}, [currentStudy]);

	const fail = useCallback((raw: unknown) => {
		const next = toViewerError(raw);
		setError(next);
		setLoading(false);
		onErrorRef.current?.(next);
	}, []);

	// The series of the active study.
	useEffect(() => {
		if (!activeStudy) return;
		const abort = new AbortController();
		setSeriesList([]);
		setActiveSeries(null);
		setError(null);
		setLoading(true);
		fetchSeries(session, root, activeStudy, abort.signal)
			.then((list) => {
				setSeriesList(list);
				setActiveSeries(list[0]?.seriesInstanceUid ?? null);
				if (list.length === 0) setLoading(false);
			})
			.catch((raw) => {
				if (!abort.signal.aborted) fail(raw);
			});
		return () => abort.abort();
	}, [activeStudy, root, session, attempt, fail]);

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
					onFrameError: (raw, imageId) => {
						void recover(raw, imageId);
					},
				});
				if (abort.signal.aborted) {
					controller.destroy();
					return;
				}
				controllerRef.current = controller;
				await controller.show(loaded);
			} catch (raw) {
				if (!abort.signal.aborted) fail(raw);
			}
		})();

		// A frame failed: probe the relay once. The session renews the ticket on a 401;
		// when it did, the stack is loaded again at the image on screen.
		async function recover(raw: unknown, imageId: string): Promise<void> {
			const before = session.generation;
			const url = stripTicketUrl(imageId);
			try {
				const probe = await session.fetch(url ?? '', {
					headers: {
						// biome-ignore lint/style/useNamingConvention: HTTP header name
						Accept: 'multipart/related; type="application/octet-stream"',
					},
					signal: abort.signal,
				});
				void probe.body?.cancel();
				if (probe.ok) {
					if (
						session.generation !== before &&
						reloadedAt.current !== session.generation
					) {
						reloadedAt.current = session.generation;
						await controllerRef.current?.reload();
					} else if (reloadedAt.current !== session.generation) {
						reloadedAt.current = session.generation;
						await controllerRef.current?.reload();
					} else {
						fail({ code: 'decode', message: String(raw) });
					}
					return;
				}
				fail(new DicomWebError(errorFromStatus(probe.status, url ?? '')));
			} catch (probeError) {
				if (!abort.signal.aborted) fail(probeError);
			}
		}

		return () => {
			abort.abort();
			controller?.destroy();
			controllerRef.current = null;
			loadedRef.current = null;
		};
	}, [seriesList, activeSeries, root, session, fail, attempt]);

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
	const isKey = keyImages.has(keyId);
	const series = seriesList.find(
		(item) => item.seriesInstanceUid === activeSeries,
	);
	const priors = studies.filter(
		(study) => study.studyInstanceUid !== currentStudy,
	);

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

	const rootClass = className ? `dv ${className}` : 'dv';
	const tabId = (name: Tab) => `${baseId}-tab-${name}`;
	const panelId = `${baseId}-panel`;

	return (
		<div className={rootClass} data-read-only={readOnly || undefined}>
			{header ? <div className="dv-header">{header}</div> : null}
			<div className="dv-body">
				<aside className="dv-panel" aria-label={messages.studies}>
					<div className="dv-tabs" role="tablist" aria-label={messages.studies}>
						{(['series', 'priors'] as const).map((name) => (
							<button
								key={name}
								id={tabId(name)}
								type="button"
								role="tab"
								className="dv-tab"
								aria-selected={tab === name}
								aria-controls={panelId}
								onClick={() => setTab(name)}
							>
								{name === 'series' ? <LayersIcon /> : <ClockIcon />}
								{name === 'series' ? messages.series : messages.priors}
							</button>
						))}
					</div>
					<div id={panelId} role="tabpanel" aria-labelledby={tabId(tab)}>
						{tab === 'series' ? (
							seriesList.length === 0 && !loading && !error ? (
								<p className="dv-empty">{messages.empty}</p>
							) : (
								<ul className="dv-list">
									{seriesList.map((item) => (
										<li key={item.seriesInstanceUid}>
											<button
												type="button"
												className="dv-item"
												aria-current={item.seriesInstanceUid === activeSeries}
												onClick={() => setActiveSeries(item.seriesInstanceUid)}
											>
												<span className="dv-item-title">
													{item.description || item.modality}
												</span>
												<span className="dv-item-meta">
													{item.modality}
													{item.instanceCount !== null
														? ` · ${item.instanceCount}`
														: ''}
												</span>
											</button>
										</li>
									))}
								</ul>
							)
						) : priors.length === 0 ? (
							<p className="dv-empty">{messages.noPriors}</p>
						) : (
							<ul className="dv-list">
								{[...studies].map((study) => (
									<li key={study.studyInstanceUid}>
										<button
											type="button"
											className="dv-item"
											aria-current={study.studyInstanceUid === activeStudy}
											onClick={() => {
												setActiveStudy(study.studyInstanceUid);
												setTab('series');
											}}
										>
											<span className="dv-item-title">
												{study.label ?? study.studyInstanceUid}
											</span>
										</button>
									</li>
								))}
							</ul>
						)}
					</div>
				</aside>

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
							<div className="dv-error">
								<div className="dv-error-card" role="alert">
									<h3>
										<AlertIcon />
										{messages.unavailableTitle}
									</h3>
									<p>{describe(error, messages)}</p>
									{error.status ? (
										<small>
											{messages.details}: HTTP {error.status}
										</small>
									) : null}
									<button
										type="button"
										className="dv-btn dv-btn--filled"
										onClick={() => setAttempt((count) => count + 1)}
									>
										{messages.retry}
									</button>
								</div>
							</div>
						) : null}
					</div>

					<div className="dv-sliderrow">
						<input
							className="dv-slider"
							type="range"
							min={0}
							max={Math.max(0, frame.count - 1)}
							value={Math.min(frame.index, Math.max(0, frame.count - 1))}
							disabled={frame.count < 2}
							aria-label={messages.slice}
							aria-valuetext={`${frame.index + 1} / ${frame.count}`}
							onChange={(event) =>
								controllerRef.current?.scrollTo(
									Number(event.currentTarget.value),
								)
							}
						/>
						<span className="dv-count" aria-live="off">
							{frame.count > 0 ? `${frame.index + 1} / ${frame.count}` : ''}
						</span>
						{readOnly ? null : (
							<button
								type="button"
								className="dv-btn dv-btn--icon"
								aria-pressed={isKey}
								aria-label={isKey ? messages.keyImageMarked : messages.keyImage}
								title={isKey ? messages.keyImageMarked : messages.keyImage}
								disabled={!current}
								onClick={markKeyImage}
							>
								<StarIcon filled={isKey} />
							</button>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}
