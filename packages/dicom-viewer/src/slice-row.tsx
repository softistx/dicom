import { Slider } from '@softistx/material/components';
import type { ViewerMessages } from './types';

interface SliceRowProps {
	messages: ViewerMessages;
	index: number;
	count: number;
	onScrollTo(index: number): void;
}

/** The scrubber: a thin bar on the image's bottom edge (play and the star live in the toolbar). */
export function SliceRow(props: SliceRowProps) {
	const { messages, index, count } = props;
	const last = Math.max(0, count - 1);
	const at = Math.min(index, last);
	return (
		<div className="dv-scrub" data-media>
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
		</div>
	);
}
