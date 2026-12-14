import { type RefObject, useEffect, useRef } from 'react';
import type { FrameState, StackController } from './stack';

interface Pane {
	frame: FrameState;
	controllerRef: RefObject<StackController | null>;
}

/** The image of a stack of `to` images at the same relative position as `index` in `from`. */
export function mapIndex(index: number, from: number, to: number): number {
	if (from <= 1 || to <= 1) return 0;
	return Math.max(
		0,
		Math.min(to - 1, Math.round((index * (to - 1)) / (from - 1))),
	);
}

/**
 * Keeps two panes in step while `enabled`: scrolling one moves the other to the same
 * relative position, and a window or level change is copied. Each move records what it
 * asked of the other pane, so the echo of that move is not sent back.
 */
export function useCompareSync(enabled: boolean, a: Pane, b: Pane): void {
	const echoA = useRef<number | null>(null);
	const echoB = useRef<number | null>(null);
	const windowEcho = useRef<string | null>(null);

	const follow = (
		source: Pane,
		target: Pane,
		ownEcho: { current: number | null },
		otherEcho: { current: number | null },
	): void => {
		const { index, count } = source.frame;
		if (ownEcho.current === index) {
			ownEcho.current = null;
			return;
		}
		const to = target.controllerRef.current;
		if (!to || count === 0) return;
		const next = mapIndex(index, count, to.count);
		if (next === to.index) return;
		otherEcho.current = next;
		to.scrollTo(next);
	};

	useEffect(() => {
		if (enabled) follow(a, b, echoA, echoB);
	}, [enabled, a.frame.index, a.frame.count]);
	useEffect(() => {
		if (enabled) follow(b, a, echoB, echoA);
	}, [enabled, b.frame.index, b.frame.count]);

	const windowOf = (pane: Pane): string | null =>
		pane.frame.window
			? `${pane.frame.window.width}/${pane.frame.window.center}`
			: null;
	const aWindow = windowOf(a);
	const bWindow = windowOf(b);
	useEffect(() => {
		if (!enabled || !a.frame.window || aWindow === windowEcho.current) return;
		if (aWindow === bWindow) return;
		windowEcho.current = aWindow;
		b.controllerRef.current?.tools.windowTo(
			a.frame.window.width,
			a.frame.window.center,
		);
	}, [enabled, aWindow]);
	useEffect(() => {
		if (!enabled || !b.frame.window || bWindow === windowEcho.current) return;
		if (aWindow === bWindow) return;
		windowEcho.current = bWindow;
		a.controllerRef.current?.tools.windowTo(
			b.frame.window.width,
			b.frame.window.center,
		);
	}, [enabled, bWindow]);
}
