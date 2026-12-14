import { describe, expect, it } from 'bun:test';
import { CINE_FPS, createCine } from './cine';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('createCine', () => {
	it('steps while playing and reports each transition once', async () => {
		let steps = 0;
		let changes = 0;
		const cine = createCine(
			() => steps++,
			() => changes++,
		);
		cine.play();
		cine.play();
		expect(cine.playing).toBe(true);
		expect(changes).toBe(1);
		await wait((1000 / CINE_FPS) * 3.5);
		cine.stop();
		cine.stop();
		expect(cine.playing).toBe(false);
		expect(changes).toBe(2);
		expect(steps).toBeGreaterThanOrEqual(2);
		const seen = steps;
		await wait((1000 / CINE_FPS) * 2);
		expect(steps).toBe(seen);
	});

	it('toggles', () => {
		const cine = createCine(
			() => {},
			() => {},
		);
		cine.toggle();
		expect(cine.playing).toBe(true);
		cine.toggle();
		expect(cine.playing).toBe(false);
	});
});
