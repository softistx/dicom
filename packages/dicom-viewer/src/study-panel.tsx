import type { ReactElement } from 'react';
import { useId, useState } from 'react';
import type { SeriesSummary } from './dicomweb';
import { formatMeasurement } from './format-measure';
import {
	AngleIcon,
	ChevronIcon,
	ClockIcon,
	CompareIcon,
	LayersIcon,
	LengthIcon,
	RoiIcon,
	RulerIcon,
	TrashIcon,
} from './icons';
import type { ViewerMeasurement, ViewerMessages, ViewerStudy } from './types';

type Tab = 'series' | 'priors' | 'measures';

const KIND_ICON = {
	length: <LengthIcon />,
	angle: <AngleIcon />,
	roi: <RoiIcon />,
} as const;

interface StudyPanelProps {
	messages: ViewerMessages;
	seriesList: readonly SeriesSummary[];
	activeSeries: string | null;
	onSeries(uid: string): void;
	studies: readonly ViewerStudy[];
	currentStudy: string | undefined;
	activeStudy: string | undefined;
	onStudy(uid: string): void;
	/** True while the series are loading or failed: no "empty" message then. */
	pending: boolean;
	/** The measurements of the series on screen; absent in read-only mode. */
	measures?:
		| {
				items: readonly ViewerMeasurement[];
				/** The 1-based image number a measurement sits on, or null. */
				imageOf(measurement: ViewerMeasurement): number | null;
				onShow(measurement: ViewerMeasurement): void;
				onDelete(measurement: ViewerMeasurement): void;
		  }
		| undefined;
	/** Comparison with a prior: absent when the host turned it off. */
	compare?:
		| {
				prior: string | undefined;
				active: boolean;
				onCompare(uid: string): void;
		  }
		| undefined;
}

/**
 * The left panel: the series of the study on screen, its priors and its measures. On a
 * phone it folds into one line (a disclosure) so the image keeps the screen.
 */
export function StudyPanel(props: StudyPanelProps) {
	const { messages, seriesList, activeSeries, studies, measures } = props;
	const baseId = useId();
	const [tab, setTab] = useState<Tab>('series');
	const [open, setOpen] = useState(false);
	const tabId = (name: Tab) => `${baseId}-tab-${name}`;
	const panelId = `${baseId}-panel`;
	const bodyId = `${baseId}-body`;
	const others = studies.filter(
		(study) => study.studyInstanceUid !== props.activeStudy,
	);
	const tabs: Tab[] = measures
		? ['series', 'priors', 'measures']
		: ['series', 'priors'];
	const label: Record<Tab, string> = {
		series: messages.series,
		priors: messages.priors,
		measures: messages.measures,
	};
	const icon: Record<Tab, ReactElement> = {
		series: <LayersIcon />,
		priors: <ClockIcon />,
		measures: <RulerIcon />,
	};
	const summary =
		seriesList.find((item) => item.seriesInstanceUid === activeSeries)
			?.description || messages.studies;

	return (
		<aside className="dv-panel" aria-label={messages.studies} data-open={open}>
			<button
				type="button"
				className="dv-panel-toggle"
				aria-expanded={open}
				aria-controls={bodyId}
				onClick={() => setOpen((now) => !now)}
			>
				<LayersIcon />
				<span className="dv-panel-summary">{summary}</span>
				<span className="dv-panel-chevron" data-open={open}>
					<ChevronIcon />
				</span>
			</button>
			<div id={bodyId} className="dv-panel-body">
				<div className="dv-tabs" role="tablist" aria-label={messages.studies}>
					{tabs.map((name) => (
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
							{icon[name]}
							{label[name]}
							{name === 'measures' && measures && measures.items.length > 0 ? (
								<span className="dv-tab-count">{measures.items.length}</span>
							) : null}
						</button>
					))}
				</div>
				<div
					id={panelId}
					role="tabpanel"
					aria-labelledby={tabId(tab)}
					className="dv-tabpanel"
				>
					{tab === 'series' ? (
						seriesList.length === 0 && !props.pending ? (
							<p className="dv-empty">{messages.empty}</p>
						) : (
							<ul className="dv-list">
								{seriesList.map((item) => (
									<li key={item.seriesInstanceUid}>
										<button
											type="button"
											className="dv-item"
											aria-current={item.seriesInstanceUid === activeSeries}
											onClick={() => {
												props.onSeries(item.seriesInstanceUid);
												setOpen(false);
											}}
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
					) : tab === 'priors' ? (
						others.length === 0 ? (
							<p className="dv-empty">{messages.noPriors}</p>
						) : (
							<ul className="dv-list">
								{others.map((study) => (
									<li key={study.studyInstanceUid} className="dv-row">
										<button
											type="button"
											className="dv-item"
											onClick={() => {
												props.onStudy(study.studyInstanceUid);
												setTab('series');
											}}
										>
											<span className="dv-item-title">
												{study.label ?? study.studyInstanceUid}
											</span>
										</button>
										{props.compare ? (
											<button
												type="button"
												className="dv-btn dv-btn--icon dv-tool"
												aria-pressed={
													props.compare.active &&
													props.compare.prior === study.studyInstanceUid
												}
												aria-label={`${messages.compare}: ${study.label ?? study.studyInstanceUid}`}
												title={messages.compare}
												onClick={() =>
													props.compare?.onCompare(study.studyInstanceUid)
												}
											>
												<CompareIcon />
											</button>
										) : null}
									</li>
								))}
							</ul>
						)
					) : measures && measures.items.length === 0 ? (
						<p className="dv-empty">{messages.noMeasures}</p>
					) : (
						<ul className="dv-list">
							{measures?.items.map((item) => {
								const image = measures.imageOf(item);
								return (
									<li key={item.id} className="dv-row">
										<button
											type="button"
											className="dv-item"
											title={messages.showImage}
											onClick={() => measures.onShow(item)}
										>
											<span className="dv-item-title dv-measure-value">
												{KIND_ICON[item.kind]}
												{formatMeasurement(item)}
											</span>
											{image === null ? null : (
												<span className="dv-item-meta">
													{messages.image} {image}
												</span>
											)}
										</button>
										<button
											type="button"
											className="dv-btn dv-btn--icon dv-tool"
											aria-label={messages.deleteMeasure}
											title={messages.deleteMeasure}
											onClick={() => measures.onDelete(item)}
										>
											<TrashIcon />
										</button>
									</li>
								);
							})}
						</ul>
					)}
				</div>
			</div>
		</aside>
	);
}
