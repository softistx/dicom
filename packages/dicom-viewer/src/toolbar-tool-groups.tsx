import {
	Icon,
	ToolbarButton,
	ToolbarGroup,
	ToolbarToggle,
} from '@softistx/material/components';
import type { IconName } from './icon-name';
import type { ReadingTool } from './reading-tools';
import type { ViewerMessages } from './types';

interface ToolGroupProps {
	messages: ViewerMessages;
	tool: ReadingTool;
	onTool(tool: ReadingTool): void;
	disabled: boolean;
}

function ToolToggle({
	id,
	label,
	icon,
	tool,
	disabled,
	onTool,
}: Omit<ToolGroupProps, 'messages'> & {
	id: ReadingTool;
	label: string;
	icon: IconName;
}) {
	return (
		<ToolbarToggle
			icon={<Icon name={icon} />}
			label={label}
			pressed={tool === id}
			disabled={disabled}
			onPressedChange={(on) => {
				if (on) onTool(id);
			}}
		/>
	);
}

/** The tools that move and window the image. */
export function NavigationGroup(props: ToolGroupProps) {
	const { messages, tool, disabled, onTool } = props;
	const shared = { tool, disabled, onTool };
	return (
		<ToolbarGroup label={messages.navigation} choice="single" priority="pinned">
			<ToolToggle
				{...shared}
				id="scroll"
				label={messages.scroll}
				icon="arrows-up-down"
			/>
			<ToolToggle
				{...shared}
				id="window"
				label={messages.windowLevel}
				icon="sun"
			/>
			<ToolToggle
				{...shared}
				id="zoom"
				label={messages.zoom}
				icon="magnifying-glass-plus"
			/>
			<ToolToggle {...shared} id="pan" label={messages.pan} icon="hand" />
		</ToolbarGroup>
	);
}

/** The tools that draw measurements, and the one that clears them. */
export function MeasureGroup({
	hasMeasures,
	onClearMeasures,
	...props
}: ToolGroupProps & { hasMeasures: boolean; onClearMeasures(): void }) {
	const { messages, tool, disabled, onTool } = props;
	const shared = { tool, disabled, onTool };
	return (
		<ToolbarGroup label={messages.measures} choice="single">
			<ToolToggle
				{...shared}
				id="length"
				label={messages.length}
				icon="ruler"
			/>
			<ToolToggle
				{...shared}
				id="angle"
				label={messages.angle}
				icon="ruler-combined"
			/>
			<ToolToggle
				{...shared}
				id="roi"
				label={messages.roi}
				icon="draw-polygon"
			/>
			<ToolbarButton
				icon={<Icon name="eraser" />}
				label={messages.clearMeasures}
				disabled={disabled || !hasMeasures}
				onClick={onClearMeasures}
			/>
		</ToolbarGroup>
	);
}
