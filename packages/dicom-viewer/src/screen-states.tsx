import {
	EmptyState,
	ErrorState,
	Skeleton,
} from '@softistx/material/components';
import type { SeriesSummary } from './dicomweb';
import { describe } from './errors';
import type { ViewerError, ViewerMessages } from './types';

interface ScreenStatesProps {
	messages: ViewerMessages;
	series: SeriesSummary | undefined;
	loading: boolean;
	error: ViewerError | null;
	onRetry(): void;
	/** True while the planes of an MPR show: the stack has no placeholder then. */
	planes: boolean;
}

/** What stands in for the image: the skeleton, the empty state or the error card. */
export function ScreenStates(props: ScreenStatesProps) {
	const { messages, series, error } = props;
	const text = error ? describe(error, messages) : '';
	return (
		<>
			{props.loading && !series && !error && !props.planes ? (
				<div
					className="dv-stage-skeleton dark"
					data-chrome="dark"
					aria-hidden="true"
				>
					<Skeleton className="dv-stage-skeleton-image" />
				</div>
			) : null}
			{!series && !props.loading && !error && !props.planes ? (
				<div className="dv-error dark" data-chrome="dark">
					<EmptyState
						size="compact"
						kind="empty"
						title={messages.emptyTitle}
						description={messages.empty}
					/>
				</div>
			) : null}
			{error ? (
				<div className="dv-error dark" data-chrome="dark">
					<ErrorState
						size="compact"
						title={messages.unavailableTitle}
						description={
							text === messages.unavailableTitle
								? messages.unavailableDescription
								: text
						}
						error={error}
						onRetry={props.onRetry}
						retryVariant="filled"
						retryLabel={messages.retry}
					/>
				</div>
			) : null}
		</>
	);
}
