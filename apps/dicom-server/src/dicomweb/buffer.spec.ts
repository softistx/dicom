import { describe, expect, it } from 'bun:test';
import { createSlots, readLimited } from './buffer';

const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('createSlots', () => {
	it('makes the third caller wait until a slot is given back', async () => {
		const hold = createSlots(2);
		const signal = new AbortController().signal;
		const first = await hold(signal);
		await hold(signal);
		let entered = false;
		const third = hold(signal).then((release) => {
			entered = true;
			return release;
		});
		await settled();
		expect(entered).toBe(false);
		first();
		first(); // twice is once
		await third;
		expect(entered).toBe(true);
		let fourth = false;
		void hold(signal).then(() => {
			fourth = true;
		});
		await settled();
		expect(fourth).toBe(false);
	});

	it('forgets a waiter that leaves, and hands the slot to the next one', async () => {
		const hold = createSlots(1);
		const release = await hold(new AbortController().signal);
		const gone = new AbortController();
		const leaver = hold(gone.signal);
		const next = hold(new AbortController().signal);
		gone.abort(new Error('left'));
		await expect(leaver).rejects.toThrow('left');
		release();
		expect(await next).toBeFunction();
	});

	it('refuses a caller already gone', async () => {
		const hold = createSlots(1);
		await expect(hold(AbortSignal.abort(new Error('left')))).rejects.toThrow(
			'left',
		);
	});
});

describe('readLimited', () => {
	it('gives up on a body that stalls', async () => {
		let cancelled = false;
		const body = new ReadableStream<Uint8Array>({
			start: (controller) => controller.enqueue(new Uint8Array([91])),
			cancel: () => {
				cancelled = true;
			},
		});
		expect(await readLimited(new Response(body), 20)).toBeUndefined();
		expect(cancelled).toBe(true);
	});
});
