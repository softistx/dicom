import {
	Badge,
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
	Icon,
	IconButton,
	Toolbar as MaterialToolbar,
	ToolbarButton,
	ToolbarGroup,
	ToolbarItemSlot,
	ToolbarSeparator,
	ToolbarToggle,
} from '@softistx/material/components';
import type { IconName } from './icon-name';
import { matchPreset, type WindowPreset } from './presets';
import type { ReadingTool } from './reading-tools';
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
	/** The layout buttons; a mode the host did not enable is absent. */
	modes?: {
		mpr?: ModeButton | undefined;
		compare?: ModeButton | undefined;
		sync?: ModeButton | undefined;
	};
}

export interface ModeButton {
	on: boolean;
	/** Why it cannot be used now (shown as its tooltip), or null. */
	unavailable: string | null;
	onToggle(): void;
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

/** The reading toolbar: material's docked Toolbar, what does not fit folds into More. */
export function Toolbar(props: ToolbarProps) {
	const { messages, tool, readOnly, disabled, phone } = props;
	const preset = matchPreset(props.window, props.presets);
	const pick = (id: ReadingTool, label: string, icon: IconName) => (
		<ToolbarToggle
			key={id}
			icon={<Icon name={icon} />}
			label={label}
			pressed={tool === id}
			disabled={disabled}
			onPressedChange={(on) => {
				if (on) props.onTool(id);
			}}
		/>
	);
	const mode = (
		item: ModeButton | undefined,
		label: string,
		icon: IconName,
	): React.ReactNode =>
		item ? (
			<ToolbarToggle
				icon={<Icon name={icon} />}
				label={item.unavailable ? `${label} (${item.unavailable})` : label}
				pressed={item.on}
				disabled={item.unavailable !== null && !item.on}
				onPressedChange={item.onToggle}
			/>
		) : null;
	const hasModes = Boolean(
		props.modes?.mpr || props.modes?.compare || props.modes?.sync,
	);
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
		<MaterialToolbar
			label={messages.tools}
			variant="docked"
			density={phone ? 'comfortable' : 'compact'}
			overflow
			moreSide={phone ? 'top' : 'bottom'}
			moreLabel={messages.moreTools}
			className="dv-toolbar"
		>
			<ToolbarGroup
				label={messages.navigation}
				choice="single"
				priority="pinned"
			>
				{pick('scroll', messages.scroll, 'arrows-up-down')}
				{pick('window', messages.windowLevel, 'sun')}
				{pick('zoom', messages.zoom, 'magnifying-glass-plus')}
				{pick('pan', messages.pan, 'hand')}
			</ToolbarGroup>
			<ToolbarSeparator />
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
							props.keyImage.marked
								? messages.keyImageMarked
								: messages.keyImage
						}
						pressed={props.keyImage.marked}
						disabled={props.keyImage.disabled}
						onPressedChange={props.keyImage.onMark}
					/>
				) : null}
			</ToolbarGroup>
			{readOnly ? null : (
				<>
					<ToolbarSeparator />
					<ToolbarGroup label={messages.measures} choice="single">
						{pick('length', messages.length, 'ruler')}
						{pick('angle', messages.angle, 'ruler-combined')}
						{pick('roi', messages.roi, 'draw-polygon')}
						<ToolbarButton
							icon={<Icon name="eraser" />}
							label={messages.clearMeasures}
							disabled={disabled || !props.hasMeasures}
							onClick={props.onClearMeasures}
						/>
					</ToolbarGroup>
				</>
			)}
			{hasModes && props.modes ? (
				<>
					<ToolbarSeparator />
					<ToolbarGroup label={messages.modes}>
						{mode(props.modes.mpr, messages.mpr, 'cube')}
						{mode(props.modes.compare, messages.compare, 'code-compare')}
						{mode(props.modes.sync, messages.syncView, 'link')}
					</ToolbarGroup>
				</>
			) : null}
			<ToolbarSeparator />
			<ToolbarGroup label={messages.imageGroup}>
				{props.presets.length > 0 ? (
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
