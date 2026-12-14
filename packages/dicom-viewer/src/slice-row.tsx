import { PauseIcon, PlayIcon, StarIcon } from './icons';
import type { ViewerMessages } from './types';

interface SliceRowProps {
	messages: ViewerMessages;
	index: number;
	count: number;
	onScrollTo(index: number): void;
	playing: boolean;
	onTogglePlay(): void;
	/** Absent in read-only mode: the key image star is a measure-side tool. */
	keyImage?: { marked: boolean; disabled: boolean; onMark(): void } | undefined;
}

/** The slider under the image, with the slice count and the key image star. */
export function SliceRow(props: SliceRowProps) {
	const { messages, index, count, keyImage } = props;
	const last = Math.max(0, count - 1);
	return (
		<div className="dv-sliderrow">
			<button
				type="button"
				className="dv-btn dv-btn--icon"
				aria-label={props.playing ? messages.pause : messages.play}
				title={props.playing ? messages.pause : messages.play}
				aria-keyshortcuts="Enter"
				disabled={count < 2}
				onClick={props.onTogglePlay}
			>
				{props.playing ? <PauseIcon /> : <PlayIcon />}
			</button>
			<input
				className="dv-slider"
				type="range"
				min={0}
				max={last}
				value={Math.min(index, last)}
				disabled={count < 2}
				aria-label={messages.slice}
				aria-valuetext={`${index + 1} / ${count}`}
				onChange={(event) =>
					props.onScrollTo(Number(event.currentTarget.value))
				}
			/>
			<span className="dv-count" aria-live="off">
				{count > 0 ? `${index + 1} / ${count}` : ''}
			</span>
			{keyImage ? (
				<button
					type="button"
					className="dv-btn dv-btn--icon"
					aria-pressed={keyImage.marked}
					aria-label={
						keyImage.marked ? messages.keyImageMarked : messages.keyImage
					}
					title={keyImage.marked ? messages.keyImageMarked : messages.keyImage}
					disabled={keyImage.disabled}
					onClick={keyImage.onMark}
				>
					<StarIcon filled={keyImage.marked} />
				</button>
			) : null}
		</div>
	);
}
