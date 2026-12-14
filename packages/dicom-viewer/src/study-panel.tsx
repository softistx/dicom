import {
	IconButton,
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from '@softistx/material/components';
import type { ReactElement } from 'react';
import { useState } from 'react';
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
 * phone it folds into one bar that opens the same content in a bottom sheet, so the
 * image keeps the screen.
 */
export function StudyPanel(props: StudyPanelProps) {
	const { messages, seriesList, activeSeries, studies, measures } = props;
	const [tab, setTab] = useState<Tab>('series');
	const [open, setOpen] = useState(false);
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

	const content = (closeOnPick: boolean) => (
		<Tabs
			value={tab}
			onValueChange={(next) => setTab(next as Tab)}
			className="dv-tabs"
		>
			<TabsList aria-label={messages.studies}>
				{tabs.map((name) => (
					<TabsTrigger key={name} value={name} icon={icon[name]}>
						{label[name]}
						{name === 'measures' && measures && measures.items.length > 0 ? (
							<span className="dv-tab-count">{measures.items.length}</span>
						) : null}
					</TabsTrigger>
				))}
			</TabsList>
			<TabsContent value="series" className="dv-tabpanel">
				{seriesList.length === 0 && !props.pending ? (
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
										if (closeOnPick) setOpen(false);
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
				)}
			</TabsContent>
			<TabsContent value="priors" className="dv-tabpanel">
				{others.length === 0 ? (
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
									<IconButton
										variant="tonal"
										size="sm"
										aria-pressed={
											props.compare.active &&
											props.compare.prior === study.studyInstanceUid
										}
										aria-label={`${messages.compare}: ${study.label ?? study.studyInstanceUid}`}
										tooltip={`${messages.compare}: ${study.label ?? study.studyInstanceUid}`}
										onClick={() => {
											props.compare?.onCompare(study.studyInstanceUid);
											if (closeOnPick) setOpen(false);
										}}
									>
										<CompareIcon />
									</IconButton>
								) : null}
							</li>
						))}
					</ul>
				)}
			</TabsContent>
			{measures ? (
				<TabsContent value="measures" className="dv-tabpanel">
					{measures.items.length === 0 ? (
						<p className="dv-empty">{messages.noMeasures}</p>
					) : (
						<ul className="dv-list">
							{measures.items.map((item) => {
								const image = measures.imageOf(item);
								return (
									<li key={item.id} className="dv-row">
										<button
											type="button"
											className="dv-item"
											title={messages.showImage}
											onClick={() => {
												measures.onShow(item);
												if (closeOnPick) setOpen(false);
											}}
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
										<IconButton
											variant="ghost"
											size="sm"
											aria-label={messages.deleteMeasure}
											tooltip={messages.deleteMeasure}
											onClick={() => measures.onDelete(item)}
										>
											<TrashIcon />
										</IconButton>
									</li>
								);
							})}
						</ul>
					)}
				</TabsContent>
			) : null}
		</Tabs>
	);

	return (
		<aside className="dv-panel" aria-label={messages.studies} data-open={open}>
			<button
				type="button"
				className="dv-panel-toggle"
				aria-haspopup="dialog"
				aria-expanded={open}
				onClick={() => setOpen(true)}
			>
				<LayersIcon />
				<span className="dv-panel-summary">{summary}</span>
				<span className="dv-panel-chevron">
					<ChevronIcon />
				</span>
			</button>
			<div className="dv-panel-body">{content(false)}</div>
			<Sheet open={open} onOpenChange={setOpen}>
				<SheetContent side="bottom" className="dv-sheet" withCloseButton>
					<SheetHeader>
						<SheetTitle>{messages.studies}</SheetTitle>
						<SheetDescription className="dv-sr">{summary}</SheetDescription>
					</SheetHeader>
					<div className="dv-sheet-body">{content(true)}</div>
				</SheetContent>
			</Sheet>
		</aside>
	);
}
