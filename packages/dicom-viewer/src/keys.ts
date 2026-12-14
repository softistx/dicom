/** What a key does in the viewport. */
export type KeyAction =
	| { type: 'scroll'; delta: number }
	| { type: 'scrollTo'; to: 'first' | 'last' }
	| { type: 'cine' }
	| { type: 'stop' }
	| { type: 'pan'; dx: number; dy: number }
	| { type: 'zoom'; factor: number }
	| { type: 'window'; width: number; center: number };

export interface KeyLike {
	key: string;
	altKey: boolean;
	ctrlKey: boolean;
	metaKey: boolean;
	shiftKey: boolean;
}

const PAN_STEP = 24;
const ZOOM_STEP = 1.1;
const WINDOW_STEP = 40;

/**
 * Maps a key to an action. Only navigation keys and Alt/Shift combinations are bound:
 * never a bare printable key (a shortcut would eat the text typed beside the viewer)
 * and never `/`. Ctrl and Meta combinations stay with the browser.
 */
export function keyAction(event: KeyLike): KeyAction | null {
	if (event.ctrlKey || event.metaKey) return null;
	const { key } = event;
	if (event.altKey) {
		const sign = event.shiftKey ? 1 : 0;
		if (sign) {
			if (key === 'ArrowUp')
				return { type: 'window', width: 0, center: WINDOW_STEP };
			if (key === 'ArrowDown')
				return { type: 'window', width: 0, center: -WINDOW_STEP };
			return null;
		}
		switch (key) {
			case 'ArrowUp':
				return { type: 'zoom', factor: ZOOM_STEP };
			case 'ArrowDown':
				return { type: 'zoom', factor: 1 / ZOOM_STEP };
			case 'ArrowRight':
				return { type: 'window', width: WINDOW_STEP, center: 0 };
			case 'ArrowLeft':
				return { type: 'window', width: -WINDOW_STEP, center: 0 };
			default:
				return null;
		}
	}
	if (event.shiftKey) {
		switch (key) {
			case 'ArrowUp':
				return { type: 'pan', dx: 0, dy: -PAN_STEP };
			case 'ArrowDown':
				return { type: 'pan', dx: 0, dy: PAN_STEP };
			case 'ArrowLeft':
				return { type: 'pan', dx: -PAN_STEP, dy: 0 };
			case 'ArrowRight':
				return { type: 'pan', dx: PAN_STEP, dy: 0 };
			default:
				return null;
		}
	}
	switch (key) {
		case 'ArrowUp':
		case 'ArrowLeft':
			return { type: 'scroll', delta: -1 };
		case 'ArrowDown':
		case 'ArrowRight':
			return { type: 'scroll', delta: 1 };
		case 'PageUp':
			return { type: 'scroll', delta: -10 };
		case 'PageDown':
			return { type: 'scroll', delta: 10 };
		case 'Home':
			return { type: 'scrollTo', to: 'first' };
		case 'End':
			return { type: 'scrollTo', to: 'last' };
		case 'Enter':
			return { type: 'cine' };
		case 'Escape':
			return { type: 'stop' };
		default:
			return null;
	}
}

/** The index a roving-focus toolbar moves to for a key, or null when the key is not for it. */
export function nextIndex(
	current: number,
	count: number,
	key: string,
): number | null {
	if (count <= 0) return null;
	switch (key) {
		case 'ArrowRight':
		case 'ArrowDown':
			return (current + 1) % count;
		case 'ArrowLeft':
		case 'ArrowUp':
			return (current - 1 + count) % count;
		case 'Home':
			return 0;
		case 'End':
			return count - 1;
		default:
			return null;
	}
}
