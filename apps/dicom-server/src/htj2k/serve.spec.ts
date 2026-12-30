import { describe, expect, it } from 'bun:test';
import { createHtj2kServer } from './serve';
import { frameKey, writeManifest } from './store';
import { memoryObjects } from './testing';

const STUDY = '1.2.3';
const SERIES = '1.2.3.1';
const INSTANCE = '1.2.3.1.1';
const ACCEPT =
	'multipart/related; type="image/jphc"; transfer-syntax=1.2.840.10008.1.2.4.202';
const path = (frames: string, series = SERIES) =>
	`/dicom-web/studies/${STUDY}/series/${series}/instances/${INSTANCE}/frames/${frames}`;

async function seeded() {
	const store = memoryObjects();
	await writeManifest(store, {
		version: 1,
		encoder: 'x',
		studyInstanceUid: STUDY,
		instanceCount: 1,
		instances: { [INSTANCE]: { series: SERIES, frames: 2 } },
		skipped: {},
		completedAt: '2026-12-14T00:00:00.000Z',
	});
	await store.put(
		frameKey(STUDY, SERIES, INSTANCE, 1),
		new Uint8Array([0xff, 0x4f, 1]),
	);
	await store.put(
		frameKey(STUDY, SERIES, INSTANCE, 2),
		new Uint8Array([0xff, 0x4f, 2]),
	);
	return store;
}

const counts: string[] = [];
const metrics = {
	count: (_: string, labels?: Record<string, string>) =>
		void counts.push(labels?.['result'] ?? ''),
};

describe('createHtj2kServer', () => {
	it('answers a multipart with the stored codestreams, in the order asked', async () => {
		const server = createHtj2kServer({
			store: await seeded(),
			metrics: metrics as never,
		});
		const answer = await server.serve({
			orthancPath: path('2,1'),
			accept: ACCEPT,
		});
		expect(answer?.contentType).toMatch(
			/^multipart\/related; type="image\/jphc"; boundary=dicom-[0-9a-f-]+; transfer-syntax=1\.2\.840\.10008\.1\.2\.4\.202$/,
		);
		const text = new TextDecoder('latin1').decode(
			await new Response(answer?.body).arrayBuffer(),
		);
		expect(text).toContain(
			'Content-Type: image/jphc; transfer-syntax=1.2.840.10008.1.2.4.202',
		);
		expect(text.indexOf('\u0002')).toBeLessThan(text.indexOf('\u0001'));
		expect(text.trimEnd().endsWith('--')).toBe(true);
		expect(counts.at(-1)).toBe('served');
	});

	it('returns nothing, so the original is served, for every miss', async () => {
		const server = createHtj2kServer({ store: await seeded() });
		expect(
			await server.serve({ orthancPath: path('1'), accept: null }),
		).toBeUndefined();
		expect(
			await server.serve({
				orthancPath: path('1'),
				accept:
					'multipart/related; type="application/octet-stream"; transfer-syntax=*',
			}),
		).toBeUndefined();
		expect(
			await server.serve({ orthancPath: path('3'), accept: ACCEPT }),
		).toBeUndefined();
		expect(
			await server.serve({ orthancPath: path('1', '9.9'), accept: ACCEPT }),
		).toBeUndefined();
		expect(
			await server.serve({
				orthancPath: '/dicom-web/studies/9.9/series/1/instances/2/frames/1',
				accept: ACCEPT,
			}),
		).toBeUndefined();
	});

	it('returns nothing when a frame object is missing or the store fails', async () => {
		const store = await seeded();
		store.objects.delete(frameKey(STUDY, SERIES, INSTANCE, 2));
		const server = createHtj2kServer({ store });
		expect(
			await server.serve({ orthancPath: path('1,2'), accept: ACCEPT }),
		).toBeUndefined();
		const failing = createHtj2kServer({
			store: {
				...store,
				bytes: async () => {
					throw new Error('s3 down');
				},
			},
			metrics: metrics as never,
		});
		expect(
			await failing.serve({ orthancPath: path('1'), accept: ACCEPT }),
		).toBeUndefined();
		expect(counts.at(-1)).toBe('error');
	});

	it('reads one frame at a time, and cuts the answer off when one disappears', async () => {
		const store = await seeded();
		const read: string[] = [];
		const server = createHtj2kServer({
			store: {
				...store,
				bytes: (key) => {
					read.push(key);
					return store.bytes(key);
				},
			},
			metrics: metrics as never,
		});
		const answer = await server.serve({
			orthancPath: path('1,2'),
			accept: ACCEPT,
		});
		// The manifest and the first frame only.
		expect(read).toHaveLength(2);
		store.objects.delete(frameKey(STUDY, SERIES, INSTANCE, 2));
		await expect(new Response(answer?.body).arrayBuffer()).rejects.toThrow(
			'disappeared',
		);
		expect(counts.at(-1)).toBe('error');
	});

	it('picks up a manifest written after a miss once its cache entry expires', async () => {
		const store = memoryObjects();
		let time = 0;
		const server = createHtj2kServer({
			store,
			manifestTtlMs: 1000,
			now: () => time,
		});
		expect(
			await server.serve({ orthancPath: path('1'), accept: ACCEPT }),
		).toBeUndefined();
		const full = await seeded();
		for (const [key, value] of full.objects) store.objects.set(key, value);
		expect(
			await server.serve({ orthancPath: path('1'), accept: ACCEPT }),
		).toBeUndefined();
		time = 2000;
		expect(
			await server.serve({ orthancPath: path('1'), accept: ACCEPT }),
		).toBeDefined();
	});
});
