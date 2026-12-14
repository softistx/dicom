import {
	Badge,
	Button,
	EmptyState,
	ErrorState,
	Icon,
	Skeleton,
} from '@softistx/material/components';
import type { KeyboardEvent, ReactNode, RefObject } from 'react';
import type { SeriesSummary } from './dicomweb';
import { describe } from './errors';
import type { FrameState } from './stack';
import type { ViewerError, ViewerMessages } from './types';

/** A measurement's value, set beside the figure it belongs to. */
export interface MeasureLabel {
	id: string;
	text: string;
	x: number;
	y: number;
}

interface ViewScreenProps {
	messages: ViewerMessages;
	canvasRef: RefObject<HTMLDivElement | null>;
	/** The stack canvas stays mounted but is hidden while the planes show. */
	hideCanvas?: boolean;
	label: string;
	onKeyDown(event: KeyboardEvent<HTMLDivElement>): void;
	series: SeriesSummary | undefined;
	frame: FrameState;
	loading: boolean;
	error: ViewerError | null;
	onRetry(): void;
	readOnly?: boolean;
	/** The value of each measurement on the image, over the canvas. */
	labels?: readonly MeasureLabel[];
	/** The planes of an MPR: they replace the stack and its corner overlays. */
	planes?: ReactNode;
	/** The prior pane of a comparison: its read-only badge shows at every width. */
	pane?: boolean;
	/** On a phone the series chip opens the study sheet. */
	onOpenStudies?: () => void;
}

/** The black screen: the image, its corner overlays, the progress and the error card. */
export function ViewScreen(props: ViewScreenProps) {
	const { messages, frame, series, error } = props;
	const text = error ? describe(error, messages) : '';
	return (
		<div
			className="dv-screen"
			aria-busy={props.loading && !series ? true : undefined}
		>
			<div
				ref={props.canvasRef}
				className="dv-canvas"
				hidden={props.hideCanvas}
				role="application"
				// biome-ignore lint/a11y/noNoninteractiveTabindex: the viewport is a focusable application region for keyboard scrolling
				tabIndex={0}
				aria-label={props.label}
				aria-roledescription={messages.viewport}
				onKeyDown={props.onKeyDown}
				onContextMenu={(event) => event.preventDefault()}
			/>
			{props.planes ? null : (
				<div className="dv-labels" aria-hidden="true">
					{props.labels?.map((label) => (
						<span
							key={label.id}
							className="dv-measure-label"
							style={{ left: label.x, top: label.y }}
						>
							{label.text}
						</span>
					))}
				</div>
			)}
			{props.planes}
			{props.readOnly ? (
				<Badge
					className={
						props.pane ? 'dv-badge--screen dv-badge--pane' : 'dv-badge--screen'
					}
					variant="soft"
					icon={<Icon name="lock" />}
				>
					{messages.readOnly}
				</Badge>
			) : null}
			{props.loading ? (
				<div
					className="dv-progress"
					role="progressbar"
					aria-label={messages.loading}
				/>
			) : null}
			{frame.refining && !error ? (
				<span className="dv-refining">{messages.lowQuality}</span>
			) : null}
			{series && !props.planes ? (
				<p className="dv-overlay dv-overlay--tl dv-overlay--text">
					{series.description || series.modality}
				</p>
			) : null}
			{props.onOpenStudies ? (
				<Button
					variant="tonal"
					surface="media"
					className="dv-chip"
					aria-haspopup="dialog"
					onClick={props.onOpenStudies}
				>
					<span className="dv-chip-text">
						{series?.description || series?.modality || messages.studies}
					</span>
					<Icon name="chevron-down" />
				</Button>
			) : null}
			{props.planes ? null : (
				<>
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
				</>
			)}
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
		</div>
	);
}
