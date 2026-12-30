import type { Types } from '@cornerstonejs/core';
import {
	addTool,
	CrosshairsTool,
	PanTool,
	StackScrollTool,
	Enums as ToolEnums,
	ToolGroupManager,
	type Types as ToolTypes,
	WindowLevelTool,
	ZoomTool,
} from '@cornerstonejs/tools';
import type { ReadingTool, ReadingTools } from './reading-tools';

const { MouseBindings } = ToolEnums;
let crosshairsRegistered = false;

/** Registers the crosshair once, with Cornerstone's global registry. */
export function registerCrosshairs(): void {
	if (!crosshairsRegistered) {
		addTool(CrosshairsTool);
		crosshairsRegistered = true;
	}
}

/** The tool group of the three planes. */
export function createPlaneToolGroup(
	groupId: string,
	viewportIds: readonly string[],
	engineId: string,
): ToolTypes.IToolGroup {
	const group = ToolGroupManager.createToolGroup(groupId);
	if (!group) throw new Error('The tool group could not be created');
	for (const tool of [
		CrosshairsTool,
		StackScrollTool,
		WindowLevelTool,
		ZoomTool,
		PanTool,
	])
		group.addTool(tool.toolName);
	for (const viewportId of viewportIds) group.addViewport(viewportId, engineId);
	return group;
}

function bindPlaneTools(
	group: ToolTypes.IToolGroup,
	selected: ReadingTool,
): void {
	const primary = (tool: ReadingTool): boolean =>
		tool === selected ||
		(tool === 'scroll' && !['window', 'zoom', 'pan'].includes(selected));
	const bind = (name: string, bindings: ToolTypes.IToolBinding[]): void => {
		group.setToolPassive(name);
		if (bindings.length > 0) group.setToolActive(name, { bindings });
	};
	bind(
		CrosshairsTool.toolName,
		primary('scroll') ? [{ mouseButton: MouseBindings.Primary }] : [],
	);
	bind(StackScrollTool.toolName, [{ mouseButton: MouseBindings.Wheel }]);
	bind(WindowLevelTool.toolName, [
		...(selected === 'window' ? [{ mouseButton: MouseBindings.Primary }] : []),
	]);
	bind(ZoomTool.toolName, [
		{ mouseButton: MouseBindings.Secondary },
		{ numTouchPoints: 2 },
		...(selected === 'zoom' ? [{ mouseButton: MouseBindings.Primary }] : []),
	]);
	bind(PanTool.toolName, [
		{ mouseButton: MouseBindings.Auxiliary },
		...(selected === 'pan' ? [{ mouseButton: MouseBindings.Primary }] : []),
	]);
}

/** The reading tools of the three planes: a change applies to all of them. */
export function createPlaneReadingTools(
	group: ToolTypes.IToolGroup,
	viewports: readonly Types.IVolumeViewport[],
	renderAll: () => void,
): ReadingTools {
	const axial = viewports[0] as Types.IVolumeViewport;
	let selected: ReadingTool = 'scroll';
	bindPlaneTools(group, selected);

	return {
		select(tool) {
			// Measures belong to the stack; a plane view keeps the crosshair instead.
			selected = ['window', 'zoom', 'pan'].includes(tool) ? tool : 'scroll';
			bindPlaneTools(group, selected);
		},
		get tool() {
			return selected;
		},
		setReadOnly() {},
		windowTo(width, center) {
			const half = Math.max(1, width) / 2;
			for (const viewport of viewports)
				viewport.setProperties({
					voiRange: { lower: center - half, upper: center + half },
				});
			renderAll();
		},
		windowBy(dWidth, dCenter) {
			const voi = (
				axial.getProperties() as
					| { voiRange?: { lower: number; upper: number } }
					| undefined
			)?.voiRange;
			if (!voi) return;
			const width = Math.max(1, voi.upper - voi.lower + dWidth);
			this.windowTo(width, (voi.upper + voi.lower) / 2 + dCenter);
		},
		toggleInvert() {
			const next = !axial.getProperties()?.invert;
			for (const viewport of viewports)
				viewport.setProperties({ invert: next });
			renderAll();
		},
		zoomBy(factor) {
			for (const viewport of viewports)
				viewport.setZoom(
					Math.min(20, Math.max(0.25, viewport.getZoom() * factor)),
				);
			renderAll();
		},
		panBy(dx, dy) {
			for (const viewport of viewports) {
				const [x, y] = viewport.getPan();
				viewport.setPan([x + dx, y + dy]);
			}
			renderAll();
		},
		reset() {
			for (const viewport of viewports) {
				viewport.resetProperties();
				viewport.resetCamera({ resetPan: true, resetZoom: true });
			}
			renderAll();
		},
		clearMeasures() {},
		removeMeasure() {},
	};
}
