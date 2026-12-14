import { expect, test } from 'bun:test';
import { mapIndex } from './use-compare-sync';

test('the same relative position in a shorter series', () => {
	expect(mapIndex(0, 24, 12)).toBe(0);
	expect(mapIndex(23, 24, 12)).toBe(11);
	expect(mapIndex(12, 24, 12)).toBe(6);
});

test('a single image maps to the first', () => {
	expect(mapIndex(5, 1, 12)).toBe(0);
	expect(mapIndex(5, 24, 1)).toBe(0);
});

test('the index stays inside the target', () => {
	expect(mapIndex(99, 24, 12)).toBe(11);
});
