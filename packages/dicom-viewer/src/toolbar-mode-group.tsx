import {
	Icon,
	ToolbarGroup,
	ToolbarToggle,
} from '@softistx/material/components';
import type { IconName } from './icon-name';
import type { ViewerMessages } from './types';

export interface ModeButton {
	on: boolean;
	/** Why it cannot be used now (shown as its tooltip), or null. */
	unavailable: string | null;
	onToggle(): void;
}

/** The layout buttons; a mode the host did not enable is absent. */
export interface ViewModes {
	mpr?: ModeButton | undefined;
	compare?: ModeButton | undefined;
	sync?: ModeButton | undefined;
}

function ModeToggle({
	item,
	label,
	icon,
}: {
	item: ModeButton | undefined;
	label: string;
	icon: IconName;
}) {
	return item ? (
		<ToolbarToggle
			icon={<Icon name={icon} />}
			label={item.unavailable ? `${label} (${item.unavailable})` : label}
			pressed={item.on}
			disabled={item.unavailable !== null && !item.on}
			onPressedChange={item.onToggle}
		/>
	) : null;
}

export function ModeGroup({
	messages,
	modes,
}: {
	messages: ViewerMessages;
	modes: ViewModes;
}) {
	return (
		<ToolbarGroup label={messages.modes}>
			<ModeToggle item={modes.mpr} label={messages.mpr} icon="cube" />
			<ModeToggle
				item={modes.compare}
				label={messages.compare}
				icon="code-compare"
			/>
			<ModeToggle item={modes.sync} label={messages.syncView} icon="link" />
		</ToolbarGroup>
	);
}
