import {
	IconButton,
	ResponsiveButton,
	SelectField,
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from '@softistx/material/components';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import {
	AngleIcon,
	CompareIcon,
	DownloadIcon,
	InvertIcon,
	LengthIcon,
	LinkIcon,
	MoreIcon,
	MprIcon,
	PanIcon,
	ResetIcon,
	RoiIcon,
	ScrollIcon,
	TrashIcon,
	WindowIcon,
	ZoomIcon,
} from './icons';
import { nextIndex } from './keys';
import { matchPreset, type WindowPreset } from './presets';
import type { ReadingTool } from './reading-tools';
import type { ViewerMessages } from './types';

interface ToolbarProps {
	messages: ViewerMessages;
	tool: ReadingTool;
	onTool(tool: ReadingTool): void;
	readOnly: boolean;
	/** Empty when the series has no presets (not a CT): the select is left out. */
	presets: readonly WindowPreset[];
	window: { width: number; center: number } | null;
	onPreset(preset: WindowPreset): void;
	invert: boolean;
	onInvert(): void;
	onReset(): void;
	onClearMeasures(): void;
	hasMeasures: boolean;
	disabled: boolean;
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

function ModeToggle(props: {
	label: string;
	icon: ReactNode;
	mode: ModeButton;
	/** Called after a toggle (the phone's sheet closes to show the image). */
	onPicked?: () => void;
}) {
	const { mode } = props;
	return (
		<ResponsiveButton
			variant="tonal"
			size="sm"
			collapse="container"
			collapseBelow="lg"
			className="dv-mode"
			data-roving=""
			icon={props.icon}
			selected={mode.on}
			tooltip={mode.unavailable ?? props.label}
			disabled={mode.unavailable !== null && !mode.on}
			onClick={() => {
				mode.onToggle();
				props.onPicked?.();
			}}
		>
			{props.label}
		</ResponsiveButton>
	);
}

function ToolButton(props: {
	label: string;
	icon: ReactNode;
	pressed?: boolean;
	disabled?: boolean;
	shortcut?: string;
	onClick(): void;
}) {
	return (
		<IconButton
			variant={props.pressed ? 'filled' : 'ghost'}
			morph="round"
			className="dv-tool"
			data-roving=""
			tooltip={props.label}
			aria-pressed={props.pressed}
			aria-keyshortcuts={props.shortcut}
			disabled={props.disabled}
			onClick={props.onClick}
		>
			{props.icon}
		</IconButton>
	);
}

/** Keeps one tab stop in the toolbar and moves it with the arrow keys (roving focus). */
function useRovingFocus() {
	const ref = useRef<HTMLDivElement>(null);
	// Runs after every render: the set of controls changes with the mode and the series.
	useEffect(() => {
		const root = ref.current;
		if (!root) return;
		const items = [...root.querySelectorAll<HTMLElement>('[data-roving]')];
		const live = items.find((item) => item.tabIndex === 0 && !isOff(item));
		const keep = live ?? items.find((item) => !isOff(item));
		for (const item of items) item.tabIndex = item === keep ? 0 : -1;
	});
	const onFocus = (event: React.FocusEvent<HTMLDivElement>): void => {
		const target = event.target as HTMLElement;
		if (!target.hasAttribute('data-roving')) return;
		for (const item of event.currentTarget.querySelectorAll<HTMLElement>(
			'[data-roving]',
		))
			item.tabIndex = item === target ? 0 : -1;
	};
	const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
		const target = event.target as HTMLElement;
		if (!target.hasAttribute('data-roving') || target.tagName === 'SELECT')
			return;
		if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
		const items = [
			...event.currentTarget.querySelectorAll<HTMLElement>('[data-roving]'),
		].filter((item) => !isOff(item));
		const to = nextIndex(items.indexOf(target), items.length, event.key);
		if (to === null) return;
		event.preventDefault();
		items[to]?.focus();
	};
	return { ref, onFocus, onKeyDown };
}

function isOff(item: HTMLElement): boolean {
	// Disabled, or not drawn (the secondary groups fold into a sheet on a phone).
	return (
		(item as HTMLButtonElement).disabled === true ||
		item.getClientRects().length === 0
	);
}

/** The reading toolbar: navigation up front, the rest inline (wide) or in a sheet (phone). */
export function Toolbar(props: ToolbarProps) {
	const { messages, tool, readOnly, disabled } = props;
	const roving = useRovingFocus();
	const [more, setMore] = useState(false);
	const preset = matchPreset(props.window, props.presets);
	const pick = (id: ReadingTool, label: string, icon: ReactNode) => (
		<ToolButton
			label={label}
			icon={icon}
			pressed={tool === id}
			disabled={disabled}
			onClick={() => {
				props.onTool(id);
				setMore(false);
			}}
		/>
	);
	const hasModes = Boolean(props.modes?.mpr || props.modes?.compare);
	const secondary = (
		<>
			{readOnly ? null : (
				<fieldset className="dv-group" aria-label={messages.measures}>
					{pick('length', messages.length, <LengthIcon />)}
					{pick('angle', messages.angle, <AngleIcon />)}
					{pick('roi', messages.roi, <RoiIcon />)}
					<ToolButton
						label={messages.clearMeasures}
						icon={<TrashIcon />}
						disabled={disabled || !props.hasMeasures}
						onClick={props.onClearMeasures}
					/>
				</fieldset>
			)}
			{hasModes && props.modes ? (
				<fieldset className="dv-group" aria-label={messages.modes}>
					{props.modes.mpr ? (
						<ModeToggle
							label={messages.mpr}
							icon={<MprIcon />}
							mode={props.modes.mpr}
							onPicked={() => setMore(false)}
						/>
					) : null}
					{props.modes.compare ? (
						<ModeToggle
							label={messages.compare}
							icon={<CompareIcon />}
							mode={props.modes.compare}
							onPicked={() => setMore(false)}
						/>
					) : null}
					{props.modes.sync ? (
						<ModeToggle
							label={messages.syncView}
							icon={<LinkIcon />}
							mode={props.modes.sync}
							onPicked={() => setMore(false)}
						/>
					) : null}
				</fieldset>
			) : null}
			<fieldset className="dv-group" aria-label={messages.imageGroup}>
				{props.presets.length > 0 ? (
					<SelectField
						className="dv-preset"
						size="sm"
						aria-label={messages.preset}
						disabled={disabled}
						value={preset ?? CUSTOM}
						options={[
							...(preset === null
								? [
										{
											value: CUSTOM,
											label: messages.presetCustom,
											disabled: true,
										},
									]
								: []),
							...props.presets.map((item) => ({
								value: item.id,
								label: messages[PRESET_LABEL[item.id]],
							})),
						]}
						onValueChange={(value) => {
							const found = props.presets.find((item) => item.id === value);
							if (found) props.onPreset(found);
						}}
					/>
				) : null}
				<ToolButton
					label={messages.invert}
					icon={<InvertIcon />}
					pressed={props.invert}
					disabled={disabled}
					onClick={props.onInvert}
				/>
				<ToolButton
					label={messages.reset}
					icon={<ResetIcon />}
					disabled={disabled}
					onClick={props.onReset}
				/>
			</fieldset>
		</>
	);
	return (
		<div
			className="dv-toolbar"
			role="toolbar"
			aria-label={messages.tools}
			aria-orientation="horizontal"
			ref={roving.ref}
			onFocus={roving.onFocus}
			onKeyDown={roving.onKeyDown}
		>
			<fieldset className="dv-group" aria-label={messages.navigation}>
				{pick('scroll', messages.scroll, <ScrollIcon />)}
				{pick('window', messages.windowLevel, <WindowIcon />)}
				{pick('zoom', messages.zoom, <ZoomIcon />)}
				{pick('pan', messages.pan, <PanIcon />)}
			</fieldset>
			<div className="dv-secondary">{secondary}</div>
			<IconButton
				variant="tonal"
				className="dv-more dv-tool"
				data-roving=""
				tooltip={messages.moreTools}
				aria-haspopup="dialog"
				aria-expanded={more}
				onClick={() => setMore(true)}
			>
				<MoreIcon />
			</IconButton>
			{props.download ? (
				<ResponsiveButton
					className="dv-download"
					data-roving=""
					icon={<DownloadIcon />}
					collapse="container"
					collapseBelow="lg"
					tooltip={messages.download}
					loading={props.download.busy}
					disabled={disabled}
					onClick={props.download.onDownload}
				>
					{messages.download}
				</ResponsiveButton>
			) : null}
			{readOnly ? (
				<span className="dv-badge dv-badge--toolbar">{messages.readOnly}</span>
			) : null}
			<Sheet open={more} onOpenChange={setMore}>
				<SheetContent side="bottom" className="dv-sheet" withCloseButton>
					<SheetHeader>
						<SheetTitle>{messages.moreTools}</SheetTitle>
						<SheetDescription className="dv-sr">
							{messages.tools}
						</SheetDescription>
					</SheetHeader>
					<div className="dv-sheet-tools">{secondary}</div>
				</SheetContent>
			</Sheet>
		</div>
	);
}
