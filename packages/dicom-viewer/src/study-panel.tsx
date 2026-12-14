import { useId, useState } from 'react';
import type { SeriesSummary } from './dicomweb';
import { ClockIcon, LayersIcon } from './icons';
import type { ViewerMessages, ViewerStudy } from './types';

type Tab = 'series' | 'priors';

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
}

/** The left panel: the series of the study on screen, and the studies to switch to. */
export function StudyPanel(props: StudyPanelProps) {
	const { messages, seriesList, activeSeries, studies } = props;
	const baseId = useId();
	const [tab, setTab] = useState<Tab>('series');
	const tabId = (name: Tab) => `${baseId}-tab-${name}`;
	const panelId = `${baseId}-panel`;
	const priors = studies.filter(
		(study) => study.studyInstanceUid !== props.currentStudy,
	);

	return (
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
										onClick={() => props.onSeries(item.seriesInstanceUid)}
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
						{studies.map((study) => (
							<li key={study.studyInstanceUid}>
								<button
									type="button"
									className="dv-item"
									aria-current={study.studyInstanceUid === props.activeStudy}
									onClick={() => {
										props.onStudy(study.studyInstanceUid);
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
	);
}
