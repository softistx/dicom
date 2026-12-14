import { IconButton, Slider } from '@softistx/material/components';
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
	const at = Math.min(index, last);
	const label = keyImage?.marked ? messages.keyImageMarked : messages.keyImage;
	return (
		<div className="dv-sliderrow">
			<IconButton
				variant="tonal"
				className="dv-tool"
				tooltip={props.playing ? messages.pause : messages.play}
				aria-keyshortcuts="Enter"
				disabled={count < 2}
				onClick={props.onTogglePlay}
			>
				{props.playing ? <PauseIcon /> : <PlayIcon />}
			</IconButton>
			<Slider
				className="dv-slider"
				aria-label={messages.slice}
				min={0}
				max={last}
				step={1}
				value={[at]}
				disabled={count < 2}
				showReadout={false}
				valueBubble={false}
				onValueChange={(value) => {
					const next = value[0];
					if (next !== undefined) props.onScrollTo(next);
				}}
			/>
			{keyImage ? (
				<IconButton
					variant="tonal"
					className="dv-tool"
					aria-pressed={keyImage.marked}
					tooltip={label}
					disabled={keyImage.disabled}
					onClick={keyImage.onMark}
				>
					<StarIcon filled={keyImage.marked} />
				</IconButton>
			) : null}
		</div>
	);
}
