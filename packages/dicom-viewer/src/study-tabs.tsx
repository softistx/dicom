import {
	Icon,
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from '@softistx/material/components';
import type { ReactElement } from 'react';
import type { SeriesSummary } from './dicomweb';
import { KeyImagesList, type KeyItem } from './key-images-list';
import { MeasuresList, type PanelMeasures } from './measures-list';
import { type PanelCompare, PriorsList } from './priors-list';
import { SeriesList } from './series-list';
import type { ViewerMessages, ViewerStudy } from './types';

export type Tab = 'series' | 'priors' | 'measures' | 'keys';

/** What the tabs of the study panel list, and what a pick does. */
export interface StudyContent {
	messages: ViewerMessages;
	seriesList: readonly SeriesSummary[];
	activeSeries: string | null;
	onSeries(uid: string): void;
	studies: readonly ViewerStudy[];
	currentStudy: string | undefined;
	activeStudy: string | undefined;
	onStudy(uid: string): void;
	/** True while the series list is being fetched: the rows are placeholders. */
	loading: boolean;
	/** The measurements of the series on screen; absent in read-only mode. */
	measures?: PanelMeasures | undefined;
	/** The key images marked in the series on screen; absent in read-only mode. */
	keys?:
		| {
				items: readonly KeyItem[];
				onShow(entry: KeyItem): void;
		  }
		| undefined;
	/** Comparison with a prior: absent when the host turned it off. */
	compare?: PanelCompare | undefined;
}

/** The tabs on offer, in order, each with its label, icon and count. */
function studyTabs(props: StudyContent, priorCount: number) {
	const { messages, measures, keys } = props;
	const tabs: {
		name: Tab;
		label: string;
		icon: ReactElement;
		count: number | undefined;
	}[] = [
		{
			name: 'series',
			label: messages.series,
			icon: <Icon name="layer-group" />,
			count: props.loading ? undefined : props.seriesList.length,
		},
		{
			name: 'priors',
			label: messages.priors,
			icon: <Icon name="clock-rotate-left" />,
			count: priorCount,
		},
	];
	if (measures) {
		tabs.push({
			name: 'measures',
			label: messages.measures,
			icon: <Icon name="ruler" />,
			count: measures.items.length,
		});
	}
	if (keys) {
		tabs.push({
			name: 'keys',
			label: messages.keyImages,
			icon: <Icon name="star" />,
			count: keys.items.length,
		});
	}
	return tabs;
}

function tabTriggers(props: StudyContent, priorCount: number) {
	return studyTabs(props, priorCount).map((item) => (
		<TabsTrigger
			key={item.name}
			value={item.name}
			icon={item.icon}
			{...(item.count === undefined ? {} : { count: item.count })}
		>
			{item.label}
		</TabsTrigger>
	));
}

/**
 * The series, priors, measures and key images of the study, as tabs. `onPicked` runs
 * after a pick that changes the image, so the phone sheet can close.
 */
export function StudyTabs({
	tab,
	onTab,
	onPicked,
	...props
}: StudyContent & {
	tab: Tab;
	onTab(tab: Tab): void;
	onPicked?: (() => void) | undefined;
}) {
	const { messages, measures, keys } = props;
	const others = props.studies.filter(
		(study) => study.studyInstanceUid !== props.activeStudy,
	);
	return (
		<Tabs
			value={tab}
			onValueChange={(next) => onTab(next as Tab)}
			className="dv-tabs"
		>
			<TabsList aria-label={messages.studies}>
				{tabTriggers(props, others.length)}
			</TabsList>
			<TabsContent value="series" className="dv-tabpanel">
				<SeriesList
					messages={messages}
					seriesList={props.seriesList}
					activeSeries={props.activeSeries}
					loading={props.loading}
					onPick={(uid) => {
						props.onSeries(uid);
						onPicked?.();
					}}
				/>
			</TabsContent>
			<TabsContent value="priors" className="dv-tabpanel">
				<PriorsList
					messages={messages}
					studies={others}
					compare={props.compare}
					onPick={(uid) => {
						props.onStudy(uid);
						onTab('series');
					}}
					onCompare={(uid) => {
						props.compare?.onCompare(uid);
						onPicked?.();
					}}
				/>
			</TabsContent>
			{measures ? (
				<TabsContent value="measures" className="dv-tabpanel">
					<MeasuresList
						messages={messages}
						measures={measures}
						onPick={(item) => {
							measures.onShow(item);
							onPicked?.();
						}}
					/>
				</TabsContent>
			) : null}
			{keys ? (
				<TabsContent value="keys" className="dv-tabpanel">
					<KeyImagesList
						messages={messages}
						items={keys.items}
						onPick={(item) => {
							keys.onShow(item);
							onPicked?.();
						}}
					/>
				</TabsContent>
			) : null}
		</Tabs>
	);
}
