import {
	EmptyState,
	Icon,
	IconButton,
	ListTile,
} from '@softistx/material/components';
import { formatMeasurement } from './format-measure';
import type { ViewerMeasurement, ViewerMessages } from './types';

const KIND_ICON = {
	length: <Icon name="ruler" />,
	angle: <Icon name="ruler-combined" />,
	roi: <Icon name="draw-polygon" />,
} as const;

export interface PanelMeasures {
	items: readonly ViewerMeasurement[];
	/** The 1-based image number a measurement sits on, or null. */
	imageOf(measurement: ViewerMeasurement): number | null;
	onShow(measurement: ViewerMeasurement): void;
	onDelete(measurement: ViewerMeasurement): void;
}

export function MeasuresList({
	messages,
	measures,
	onPick,
}: {
	messages: ViewerMessages;
	measures: PanelMeasures;
	onPick(item: ViewerMeasurement): void;
}) {
	return measures.items.length === 0 ? (
		<EmptyState size="compact" kind="empty" title={messages.noMeasures} />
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
						subtitle={image === null ? undefined : `${messages.image} ${image}`}
						onClick={() => onPick(item)}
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
	);
}
