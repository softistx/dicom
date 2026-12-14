import {
	EmptyState,
	Icon,
	IconButton,
	ListTile,
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
	Skeleton,
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from '@softistx/material/components';
import type { ReactElement } from 'react';
import { useState } from 'react';
import type { SeriesSummary } from './dicomweb';
import { formatMeasurement } from './format-measure';
import type { ViewerMeasurement, ViewerMessages, ViewerStudy } from './types';

type Tab = 'series' | 'priors' | 'measures';

const KIND_ICON = {
	length: <Icon name="ruler" />,
	angle: <Icon name="angle-left" />,
	roi: <Icon name="draw-polygon" />,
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
	/** True while the series list is being fetched: the rows are placeholders. */
	loading: boolean;
	/** The study sheet (phone), controlled so the image's chip can open it. */
	open: boolean;
	onOpenChange(open: boolean): void;
	/** Dark chrome: the portaled sheet wears the same scope as the viewer. */
	dark?: boolean;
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
	const { open, onOpenChange: setOpen } = props;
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
		series: <Icon name="layer-group" />,
		priors: <Icon name="clock-rotate-left" />,
		measures: <Icon name="ruler" />,
	};
	const counts: Record<Tab, number | undefined> = {
		series: props.loading ? undefined : seriesList.length,
		priors: others.length,
		measures: measures?.items.length,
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
			<TabsList
				aria-label={messages.studies}
				{...(closeOnPick ? {} : { compactLabels: 'none' as const })}
			>
				{tabs.map((name) => (
					<TabsTrigger
						key={name}
						value={name}
						icon={icon[name]}
						{...(counts[name] === undefined ? {} : { count: counts[name] })}
					>
						{label[name]}
					</TabsTrigger>
				))}
			</TabsList>
			<TabsContent value="series" className="dv-tabpanel">
				{props.loading && seriesList.length === 0 ? (
					<div
						className="dv-skeleton"
						role="status"
						aria-label={messages.loading}
					>
						{[0, 1, 2, 3].map((row) => (
							<div key={row} className="dv-skeleton-row">
								<Skeleton className="dv-skeleton-icon" />
								<div className="dv-skeleton-text">
									<Skeleton className="dv-skeleton-line" />
									<Skeleton className="dv-skeleton-line dv-skeleton-line--short" />
								</div>
							</div>
						))}
					</div>
				) : seriesList.length === 0 && !props.pending ? (
					<EmptyState
						size="compact"
						kind="empty"
						description={messages.empty}
					/>
				) : (
					<ul className="dv-list">
						{seriesList.map((item) => (
							<ListTile
								as="li"
								key={item.seriesInstanceUid}
								size="sm"
								leading={<Icon name="layer-group" />}
								title={item.description || item.modality}
								subtitle={`${item.modality}${item.instanceCount !== null ? ` · ${item.instanceCount}` : ''}`}
								selected={item.seriesInstanceUid === activeSeries}
								onClick={() => {
									props.onSeries(item.seriesInstanceUid);
									if (closeOnPick) setOpen(false);
								}}
							/>
						))}
					</ul>
				)}
			</TabsContent>
			<TabsContent value="priors" className="dv-tabpanel">
				{others.length === 0 ? (
					<EmptyState
						size="compact"
						kind="empty"
						description={messages.noPriors}
					/>
				) : (
					<ul className="dv-list">
						{others.map((study) => {
							const name = study.label ?? study.studyInstanceUid;
							return (
								<ListTile
									as="li"
									key={study.studyInstanceUid}
									size="sm"
									leading={<Icon name="clock-rotate-left" />}
									title={name}
									onClick={() => {
										props.onStudy(study.studyInstanceUid);
										setTab('series');
									}}
									actions={
										props.compare ? (
											<IconButton
												variant="ghost"
												size="sm"
												aria-pressed={
													props.compare.active &&
													props.compare.prior === study.studyInstanceUid
												}
												aria-label={`${messages.compare}: ${name}`}
												tooltip={`${messages.compare}: ${name}`}
												onClick={() => {
													props.compare?.onCompare(study.studyInstanceUid);
													if (closeOnPick) setOpen(false);
												}}
											>
												<Icon name="code-compare" />
											</IconButton>
										) : undefined
									}
								/>
							);
						})}
					</ul>
				)}
			</TabsContent>
			{measures ? (
				<TabsContent value="measures" className="dv-tabpanel">
					{measures.items.length === 0 ? (
						<EmptyState
							size="compact"
							kind="empty"
							description={messages.noMeasures}
						/>
					) : (
						<ul className="dv-list">
							{measures.items.map((item) => {
								const image = measures.imageOf(item);
								return (
									<ListTile
										as="li"
										key={item.id}
										size="sm"
										leading={KIND_ICON[item.kind]}
										title={formatMeasurement(item)}
										subtitle={
											image === null ? undefined : `${messages.image} ${image}`
										}
										onClick={() => {
											measures.onShow(item);
											if (closeOnPick) setOpen(false);
										}}
										actions={
											<IconButton
												variant="ghost"
												size="sm"
												aria-label={messages.deleteMeasure}
												tooltip={messages.deleteMeasure}
												onClick={() => measures.onDelete(item)}
											>
												<Icon name="trash" />
											</IconButton>
										}
									/>
								);
							})}
						</ul>
					)}
				</TabsContent>
			) : null}
		</Tabs>
	);

	return (
		<aside className="dv-panel" aria-label={messages.studies}>
			<div className="dv-panel-body">{content(false)}</div>
			<Sheet open={open} onOpenChange={setOpen}>
				<SheetContent
					side="bottom"
					className={props.dark ? 'dv-sheet dark' : 'dv-sheet'}
					data-chrome={props.dark ? 'dark' : undefined}
					withCloseButton
				>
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
