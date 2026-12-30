import { Icon, ListTile, Skeleton } from '@softistx/material/components';
import type { SeriesSummary } from './dicomweb';
import type { ViewerMessages } from './types';

export function SeriesList({
	messages,
	seriesList,
	activeSeries,
	loading,
	onPick,
}: {
	messages: ViewerMessages;
	seriesList: readonly SeriesSummary[];
	activeSeries: string | null;
	/** True while the series list is being fetched: the rows are placeholders. */
	loading: boolean;
	onPick(uid: string): void;
}) {
	if (loading && seriesList.length === 0) {
		return (
			<div className="dv-skeleton" role="status" aria-label={messages.loading}>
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
		);
	}
	return seriesList.length === 0 ? null : (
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
					onClick={() => onPick(item.seriesInstanceUid)}
				/>
			))}
		</ul>
	);
}
