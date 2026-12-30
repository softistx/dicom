import {
	Badge,
	Icon,
	Toolbar as MaterialToolbar,
	ToolbarButton,
	ToolbarGroup,
	ToolbarItemSlot,
	ToolbarSeparator,
} from '@softistx/material/components';
import type { WindowPreset } from './presets';
import type { ReadingTool } from './reading-tools';
import { ImageGroup } from './toolbar-image-group';
import { ModeGroup, type ViewModes } from './toolbar-mode-group';
import { SliceGroup } from './toolbar-slice-group';
import { MeasureGroup, NavigationGroup } from './toolbar-tool-groups';
import type { ViewerMessages } from './types';

interface ToolbarProps {
	messages: ViewerMessages;
	tool: ReadingTool;
	onTool(tool: ReadingTool): void;
	readOnly: boolean;
	/** Empty when the series has no presets (not a CT): the preset menu is left out. */
	presets: readonly WindowPreset[];
	window: { width: number; center: number } | null;
	onPreset(preset: WindowPreset): void;
	invert: boolean;
	onInvert(): void;
	onReset(): void;
	onClearMeasures(): void;
	hasMeasures: boolean;
	disabled: boolean;
	/** True in a phone-width container: 40 px items, the More menu opens upward. */
	phone: boolean;
	cine: { playing: boolean; onToggle(): void };
	/** Absent in read-only mode: the key image star is a measure-side tool. */
	keyImage?: { marked: boolean; disabled: boolean; onMark(): void } | undefined;
	/** The host's download action; absent when the host gave none. */
	download?: { busy: boolean; onDownload(): void } | undefined;
	modes?: ViewModes;
}

/** The reading toolbar: material's docked Toolbar, what does not fit folds into More. */
export function Toolbar(props: ToolbarProps) {
	const { messages, tool, onTool, readOnly, disabled, phone } = props;
	const hasModes = Boolean(
		props.modes?.mpr || props.modes?.compare || props.modes?.sync,
	);
	return (
		<MaterialToolbar
			label={messages.tools}
			variant="docked"
			density={phone ? 'comfortable' : 'compact'}
			overflow
			moreSide={phone ? 'top' : 'bottom'}
			moreLabel={messages.moreTools}
			className="dv-toolbar"
		>
			<NavigationGroup
				messages={messages}
				tool={tool}
				onTool={onTool}
				disabled={disabled}
			/>
			<ToolbarSeparator />
			<SliceGroup
				messages={messages}
				phone={phone}
				disabled={disabled}
				cine={props.cine}
				keyImage={props.keyImage}
			/>
			{readOnly ? null : (
				<>
					<ToolbarSeparator />
					<MeasureGroup
						messages={messages}
						tool={tool}
						onTool={onTool}
						disabled={disabled}
						hasMeasures={props.hasMeasures}
						onClearMeasures={props.onClearMeasures}
					/>
				</>
			)}
			{hasModes && props.modes ? (
				<>
					<ToolbarSeparator />
					<ModeGroup messages={messages} modes={props.modes} />
				</>
			) : null}
			<ToolbarSeparator />
			<ImageGroup
				messages={messages}
				presets={props.presets}
				window={props.window}
				onPreset={props.onPreset}
				disabled={disabled}
				invert={props.invert}
				onInvert={props.onInvert}
				onReset={props.onReset}
			/>
			{props.download ? (
				<>
					<ToolbarSeparator />
					<ToolbarButton
						icon={<Icon name="download" />}
						label={messages.download}
						disabled={disabled || props.download.busy}
						onClick={props.download.onDownload}
					/>
				</>
			) : null}
			{readOnly && !phone ? (
				<ToolbarGroup label={messages.readOnly} priority="pinned">
					<ToolbarItemSlot
						label={messages.readOnly}
						fit={false}
						more={{ kind: 'none' }}
					>
						<Badge
							className="dv-badge--toolbar"
							variant="soft"
							icon={<Icon name="lock" />}
						>
							{messages.readOnly}
						</Badge>
					</ToolbarItemSlot>
				</ToolbarGroup>
			) : null}
		</MaterialToolbar>
	);
}
