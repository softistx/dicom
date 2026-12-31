import {
	Icon,
	ToolbarButton,
	ToolbarGroup,
	ToolbarToggle,
} from '@softistx/material/components';
import { PresetMenu, type PresetMenuProps } from './toolbar-preset-menu';

interface ImageGroupProps extends PresetMenuProps {
	invert: boolean;
	onInvert(): void;
	onReset(): void;
}

/** What changes how the image looks: presets, invert, reset. */
export function ImageGroup(props: ImageGroupProps) {
	const { messages, disabled } = props;
	return (
		<ToolbarGroup label={messages.imageGroup}>
			{props.presets.length > 0 ? (
				<PresetMenu
					messages={messages}
					presets={props.presets}
					window={props.window}
					onPreset={props.onPreset}
					disabled={disabled}
				/>
			) : null}
			<ToolbarToggle
				icon={<Icon name="circle-half-stroke" />}
				label={messages.invert}
				pressed={props.invert}
				disabled={disabled}
				onPressedChange={props.onInvert}
			/>
			<ToolbarButton
				icon={<Icon name="rotate-left" />}
				label={messages.reset}
				disabled={disabled}
				onClick={props.onReset}
			/>
		</ToolbarGroup>
	);
}
