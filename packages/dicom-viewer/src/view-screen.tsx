import { Badge, Icon } from '@softistx/material/components';
import type { KeyboardEvent, ReactNode, RefObject } from 'react';
import type { SeriesSummary } from './dicomweb';
import { MeasureLayer, StudyChip } from './screen-overlays';
import { ScreenStates } from './screen-states';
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
			{props.planes ? null : <MeasureLayer labels={props.labels} />}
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
				<StudyChip
					messages={messages}
					series={series}
					onOpen={props.onOpenStudies}
				/>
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
			<ScreenStates
				messages={messages}
				series={series}
				loading={props.loading}
				error={error}
				onRetry={props.onRetry}
				planes={Boolean(props.planes)}
			/>
		</div>
	);
}
