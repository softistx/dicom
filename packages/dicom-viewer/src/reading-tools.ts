import type { Types } from '@cornerstonejs/core';
import {
	AngleTool,
	addTool,
	annotation,
	EllipticalROITool,
	LengthTool,
	PanTool,
	StackScrollTool,
	Enums as ToolEnums,
	type Types as ToolTypes,
	WindowLevelTool,
	ZoomTool,
} from '@cornerstonejs/tools';

/** The tool the primary button (one finger on a touch screen) drives. */
export type ReadingTool =
	'scroll' | 'window' | 'zoom' | 'pan' | 'length' | 'angle' | 'roi';

export const MEASURE_TOOLS: readonly ReadingTool[] = ['length', 'angle', 'roi'];

const CLASSES = {
	scroll: StackScrollTool,
	window: WindowLevelTool,
	zoom: ZoomTool,
	pan: PanTool,
	length: LengthTool,
	angle: AngleTool,
	roi: EllipticalROITool,
} as const;

/** Registers the tools once, with Cornerstone's global registry. */
export function registerReadingTools(): void {
	for (const tool of Object.values(CLASSES)) addTool(tool);
}

const { MouseBindings } = ToolEnums;
type Binding = ToolTypes.IToolBinding;

/** The bindings of a tool for the selected one: the always-on ones, plus the primary button. */
function bindingsFor(tool: ReadingTool, selected: ReadingTool): Binding[] {
	const bindings: Binding[] = [];
	if (tool === 'scroll') bindings.push({ mouseButton: MouseBindings.Wheel });
	// Right button and two fingers zoom (pinch) and pan (two-finger drag) at any time.
	if (tool === 'zoom') {
		bindings.push({ mouseButton: MouseBindings.Secondary });
		bindings.push({ numTouchPoints: 2 });
	}
	if (tool === 'pan') bindings.push({ mouseButton: MouseBindings.Auxiliary });
	if (tool === selected) bindings.push({ mouseButton: MouseBindings.Primary });
	return bindings;
}

export interface ReadingTools {
	select(tool: ReadingTool): void;
	readonly tool: ReadingTool;
	setReadOnly(readOnly: boolean): void;
	windowTo(width: number, center: number): void;
	windowBy(dWidth: number, dCenter: number): void;
	toggleInvert(): void;
	zoomBy(factor: number): void;
	panBy(dx: number, dy: number): void;
	/** Back to the image's own window, orientation, zoom and pan. */
	reset(): void;
	/** Removes every measurement (a viewer owns the global annotation state while mounted). */
	clearMeasures(): void;
	/** Removes one measurement by its id. */
	removeMeasure(id: string): void;
}

/** Binds every reading tool for the selected one; measuring tools are off when read-only. */
function applyBindings(
	toolGroup: ToolTypes.IToolGroup,
	selected: ReadingTool,
	readOnly: boolean,
): void {
	for (const [name, tool] of Object.entries(CLASSES)) {
		const key = name as ReadingTool;
		if (readOnly && MEASURE_TOOLS.includes(key)) {
			toolGroup.setToolDisabled(tool.toolName);
			continue;
		}
		// setToolActive merges with the previous bindings: drop the old primary one first.
		toolGroup.setToolPassive(tool.toolName);
		const bindings = bindingsFor(key, selected);
		if (bindings.length > 0)
			toolGroup.setToolActive(tool.toolName, { bindings });
	}
}

/** Measurements follow the theme's primary colour, with the viewer's own token. */
function styleMeasurements(element: HTMLElement): void {
	const computed = getComputedStyle(element);
	const colour = computed.getPropertyValue('--dv-meas').trim();
	if (!colour) return;
	// The value labels are HTML beside the canvas (see watchAnchors): Cornerstone's own
	// text boxes set a `style` attribute that a strict CSP refuses.
	const textBox: Record<string, boolean> = { textBoxVisibility: false };
	annotation.config.style.setDefaultToolStyles({
		global: {
			color: colour,
			colorHighlighted: colour,
			colorSelected: colour,
			lineWidth: '2',
			lineWidthHighlighted: '2',
			lineWidthSelected: '2',
			...textBox,
		},
	});
}

/** The reading tools of one stack viewport, bound to its tool group. */
export function createReadingTools(
	toolGroup: ToolTypes.IToolGroup,
	viewport: Types.IStackViewport,
	element: HTMLElement,
	changed: () => void,
): ReadingTools {
	for (const tool of Object.values(CLASSES)) toolGroup.addTool(tool.toolName);

	styleMeasurements(element);

	let selected: ReadingTool = 'scroll';
	let readOnly = false;

	const apply = (): void => applyBindings(toolGroup, selected, readOnly);
	apply();

	const render = (): void => {
		viewport.render();
		changed();
	};

	return {
		select(tool) {
			selected = readOnly && MEASURE_TOOLS.includes(tool) ? 'scroll' : tool;
			apply();
		},
		get tool() {
			return selected;
		},
		setReadOnly(next) {
			readOnly = next;
			if (next && MEASURE_TOOLS.includes(selected)) selected = 'scroll';
			apply();
		},
		windowTo(width, center) {
			const half = Math.max(1, width) / 2;
			viewport.setProperties({
				voiRange: { lower: center - half, upper: center + half },
			});
			render();
		},
		windowBy(dWidth, dCenter) {
			const voi = viewport.getProperties().voiRange;
			if (!voi) return;
			const width = Math.max(1, voi.upper - voi.lower + dWidth);
			this.windowTo(width, (voi.upper + voi.lower) / 2 + dCenter);
		},
		toggleInvert() {
			viewport.setProperties({ invert: !viewport.getProperties().invert });
			render();
		},
		zoomBy(factor) {
			viewport.setZoom(
				Math.min(20, Math.max(0.25, viewport.getZoom() * factor)),
			);
			render();
		},
		panBy(dx, dy) {
			const [x, y] = viewport.getPan();
			viewport.setPan([x + dx, y + dy]);
			render();
		},
		reset() {
			viewport.resetProperties();
			viewport.resetCamera({ resetPan: true, resetZoom: true });
			render();
		},
		clearMeasures() {
			annotation.state.removeAllAnnotations();
			render();
		},
		removeMeasure(id) {
			annotation.state.removeAnnotation(id);
			render();
		},
	};
}
