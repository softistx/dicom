import {
	Icon,
	ToolbarButton,
	ToolbarGroup,
	ToolbarToggle,
} from '@softistx/material/components';
import type { ViewerMessages } from './types';

interface SliceGroupProps {
	messages: ViewerMessages;
	phone: boolean;
	disabled: boolean;
	cine: { playing: boolean; onToggle(): void };
	/** Absent in read-only mode: the key image star is a measure-side tool. */
	keyImage?: { marked: boolean; disabled: boolean; onMark(): void } | undefined;
}

/** What acts on the slice on screen: cine and the key image star. */
export function SliceGroup(props: SliceGroupProps) {
	const { messages, phone, disabled } = props;
	return (
		<ToolbarGroup
			label={messages.slice}
			{...(phone ? {} : { priority: 'pinned' as const })}
		>
			<ToolbarButton
				icon={<Icon name={props.cine.playing ? 'pause' : 'play'} />}
				label={props.cine.playing ? messages.pause : messages.play}
				aria-keyshortcuts="Enter"
				disabled={disabled}
				onClick={props.cine.onToggle}
			/>
			{props.keyImage ? (
				<ToolbarToggle
					icon={<Icon name="star" />}
					label={
						props.keyImage.marked ? messages.keyImageMarked : messages.keyImage
					}
					pressed={props.keyImage.marked}
					disabled={props.keyImage.disabled}
					onPressedChange={props.keyImage.onMark}
				/>
			) : null}
		</ToolbarGroup>
	);
}
