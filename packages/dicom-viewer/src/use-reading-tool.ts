import {
	type Dispatch,
	type RefObject,
	type SetStateAction,
	useEffect,
	useRef,
	useState,
} from 'react';
import { MEASURE_TOOLS, type ReadingTool } from './reading-tools';
import type { StackController } from './stack';

/** The tool a pane that never measures holds while the other one uses `tool`. */
export function withoutMeasure(tool: ReadingTool): ReadingTool {
	return MEASURE_TOOLS.includes(tool) ? 'scroll' : tool;
}

/** The picked tool, with refs for the controllers created later. */
export function useReadingTool(readOnly: boolean) {
	const [tool, setTool] = useState<ReadingTool>('scroll');
	const toolRef = useRef(tool);
	toolRef.current = tool;
	const readOnlyRef = useRef(readOnly);
	readOnlyRef.current = readOnly;
	return { tool, setTool, toolRef, readOnlyRef };
}

/** A host that flips read-only keeps the viewer and its tools in step. */
export function useReadOnlyTools(
	readOnly: boolean,
	controllerRef: RefObject<StackController | null>,
	activeSeries: string | null,
	setTool: Dispatch<SetStateAction<ReadingTool>>,
): void {
	useEffect(() => {
		controllerRef.current?.tools.setReadOnly(readOnly);
		if (readOnly) setTool(withoutMeasure);
	}, [readOnly, controllerRef, activeSeries, setTool]);
}
