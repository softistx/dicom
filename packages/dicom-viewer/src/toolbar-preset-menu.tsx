import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
	Icon,
	IconButton,
	ToolbarItemSlot,
} from '@softistx/material/components';
import { matchPreset, type WindowPreset } from './presets';
import type { ViewerMessages } from './types';

export interface PresetMenuProps {
	messages: ViewerMessages;
	/** Empty when the series has no presets (not a CT): the preset menu is left out. */
	presets: readonly WindowPreset[];
	window: { width: number; center: number } | null;
	onPreset(preset: WindowPreset): void;
	disabled: boolean;
}

const PRESET_LABEL: Record<WindowPreset['id'], keyof ViewerMessages> = {
	lung: 'presetLung',
	bone: 'presetBone',
	brain: 'presetBrain',
	softTissue: 'presetSoftTissue',
	mediastinum: 'presetMediastinum',
	abdomen: 'presetAbdomen',
};

const CUSTOM = 'custom';

/** The window presets, as a menu in the bar and a submenu in More. */
export function PresetMenu(props: PresetMenuProps) {
	const { messages, disabled } = props;
	const preset = matchPreset(props.window, props.presets);
	const presetItems = (
		<DropdownMenuRadioGroup
			value={preset ?? CUSTOM}
			onValueChange={(value) => {
				const found = props.presets.find((item) => item.id === value);
				if (found) props.onPreset(found);
			}}
		>
			{preset === null ? (
				<DropdownMenuRadioItem value={CUSTOM} disabled>
					{messages.presetCustom}
				</DropdownMenuRadioItem>
			) : null}
			{props.presets.map((item) => (
				<DropdownMenuRadioItem key={item.id} value={item.id}>
					{messages[PRESET_LABEL[item.id]]}
				</DropdownMenuRadioItem>
			))}
		</DropdownMenuRadioGroup>
	);
	const presetLabel = preset
		? messages[PRESET_LABEL[preset]]
		: messages.presetCustom;
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<ToolbarItemSlot
					label={messages.preset}
					icon={<Icon name="sliders" />}
					more={{
						kind: 'submenu',
						content: presetItems,
						value: presetLabel,
					}}
				>
					<IconButton
						variant="ghost"
						aria-label={`${messages.preset}: ${presetLabel}`}
						tooltip={`${messages.preset}: ${presetLabel}`}
						disabled={disabled}
					>
						<Icon name="sliders" />
					</IconButton>
				</ToolbarItemSlot>
			</DropdownMenuTrigger>
			<DropdownMenuContent>{presetItems}</DropdownMenuContent>
		</DropdownMenu>
	);
}
