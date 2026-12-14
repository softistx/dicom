import { describe, expect, test } from 'bun:test';
import { type KeyLike, keyAction, nextIndex } from './keys';

const key = (name: string, extra: Partial<KeyLike> = {}): KeyLike => ({
	key: name,
	altKey: false,
	ctrlKey: false,
	metaKey: false,
	shiftKey: false,
	...extra,
});

describe('keyAction', () => {
	test('navigation keys scroll, jump, play and stop', () => {
		expect(keyAction(key('ArrowDown'))).toEqual({ type: 'scroll', delta: 1 });
		expect(keyAction(key('ArrowLeft'))).toEqual({ type: 'scroll', delta: -1 });
		expect(keyAction(key('PageDown'))).toEqual({ type: 'scroll', delta: 10 });
		expect(keyAction(key('End'))).toEqual({ type: 'scrollTo', to: 'last' });
		expect(keyAction(key('Enter'))).toEqual({ type: 'cine' });
		expect(keyAction(key('Escape'))).toEqual({ type: 'stop' });
	});

	test('shift pans, alt zooms and windows', () => {
		expect(keyAction(key('ArrowLeft', { shiftKey: true }))).toMatchObject({
			type: 'pan',
			dx: -24,
		});
		expect(keyAction(key('ArrowUp', { altKey: true }))).toMatchObject({
			type: 'zoom',
		});
		expect(keyAction(key('ArrowRight', { altKey: true }))).toMatchObject({
			type: 'window',
			width: 40,
		});
		expect(
			keyAction(key('ArrowUp', { altKey: true, shiftKey: true })),
		).toMatchObject({ type: 'window', center: 40 });
	});

	test('never binds a printable key, a slash, or a browser combination', () => {
		for (const printable of ['a', 'f', 'w', 'z', '/', ' ', '+', '-', '1'])
			expect(keyAction(key(printable))).toBeNull();
		expect(keyAction(key('ArrowDown', { ctrlKey: true }))).toBeNull();
		expect(keyAction(key('Home', { metaKey: true }))).toBeNull();
		expect(keyAction(key('k', { metaKey: true }))).toBeNull();
	});
});

describe('nextIndex', () => {
	test('wraps around and jumps to the ends', () => {
		expect(nextIndex(2, 3, 'ArrowRight')).toBe(0);
		expect(nextIndex(0, 3, 'ArrowLeft')).toBe(2);
		expect(nextIndex(1, 5, 'Home')).toBe(0);
		expect(nextIndex(1, 5, 'End')).toBe(4);
		expect(nextIndex(1, 5, 'a')).toBeNull();
		expect(nextIndex(0, 0, 'Home')).toBeNull();
	});
});
