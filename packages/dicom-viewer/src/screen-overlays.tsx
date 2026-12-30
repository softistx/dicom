import { Button, Icon } from '@softistx/material/components';
import type { SeriesSummary } from './dicomweb';
import type { ViewerMessages } from './types';
import type { MeasureLabel } from './view-screen';

/** The value of each measurement, over the canvas. */
export function MeasureLayer({
	labels,
}: {
	labels: readonly MeasureLabel[] | undefined;
}) {
	return (
		<div className="dv-labels" aria-hidden="true">
			{labels?.map((label) => (
				<span
					key={label.id}
					className="dv-measure-label"
					style={{ left: label.x, top: label.y }}
				>
					{label.text}
				</span>
			))}
		</div>
	);
}

/** The series on screen as a chip that opens the study sheet. */
export function StudyChip({
	messages,
	series,
	onOpen,
}: {
	messages: ViewerMessages;
	series: SeriesSummary | undefined;
	onOpen(): void;
}) {
	return (
		<Button
			variant="tonal"
			surface="media"
			className="dv-chip"
			aria-haspopup="dialog"
			onClick={onOpen}
		>
			<span className="dv-chip-text">
				{series?.description || series?.modality || messages.studies}
			</span>
			<Icon name="chevron-down" />
		</Button>
	);
}
