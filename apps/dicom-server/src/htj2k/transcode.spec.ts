// biome-ignore-all lint/style/useNamingConvention: Orthanc's JSON and DICOM keywords
import { describe, expect, it } from 'bun:test';
import { ENCODER_ID, EncodeError, type Encoder } from './encoder';
import { frameKey, manifestKey, readManifest } from './store';
import { memoryObjects } from './testing';
import { createTranscoder } from './transcode';

const STUDY = '1.2.3';
const SERIES = '1.2.3.1';
const ORTHANC_STUDY = 'aaaaaaaa-bbbbbbbb-cccccccc-dddddddd-eeeeeeee';
const EXPLICIT = '1.2.840.10008.1.2.1';

const tagsOf = (sop: string, extra: Record<string, string> = {}) => ({
	SOPInstanceUID: sop,
	PhotometricInterpretation: 'MONOCHROME2',
	SamplesPerPixel: '1',
	Rows: '2',
	Columns: '2',
	BitsAllocated: '8',
	BitsStored: '8',
	HighBit: '7',
	PixelRepresentation: '0',
	...extra,
});

interface Instance {
	id: string;
	tags: ReturnType<typeof tagsOf>;
	syntax?: string;
	pixels?: Uint8Array;
}

function fakeOrthanc(instances: Instance[], found: boolean | number = true) {
	const requests: string[] = [];
	return {
		requests,
		async lookup() {
			const holders = found === true ? 1 : found === false ? 0 : found;
			return Array.from({ length: holders }, (_, index) => ({
				ID: `${index.toString(16).padStart(8, '0')}${ORTHANC_STUDY.slice(8)}`,
				Type: 'Study',
			}));
		},
		async getJson<T>(path: string): Promise<T> {
			requests.push(path);
			if (path.endsWith('/series?expand'))
				return [
					{
						MainDicomTags: { SeriesInstanceUID: SERIES },
						Instances: instances.map((i) => i.id),
					},
				] as T;
			const hit = instances.find((i) => path.includes(i.id));
			return hit?.tags as T;
		},
		async stream(path: string) {
			requests.push(path);
			const hit = instances.find((i) => path.includes(i.id));
			if (path.endsWith('/metadata/TransferSyntax'))
				return new Response(`${hit?.syntax ?? EXPLICIT}\n`);
			const pixels = hit?.pixels ?? new Uint8Array(4);
			return new Response(Buffer.from(pixels));
		},
	};
}

const okEncoder = (calls: number[] = []): Encoder => ({
	async encode(pixels) {
		calls.push(pixels.length);
		return new Uint8Array([0xff, 0x4f, 1, 2]);
	},
});

const id = (n: number) =>
	`${n.toString(16).padStart(8, '0')}-bbbbbbbb-cccccccc-dddddddd-eeeeeeee`;

describe('transcodeStudy', () => {
	it('encodes every frame, then writes the manifest last', async () => {
		const store = memoryObjects();
		const instances: Instance[] = [
			{
				id: id(1),
				tags: tagsOf('1.2.3.1.1', { NumberOfFrames: '2' }),
				pixels: new Uint8Array(4),
			},
			{ id: id(2), tags: tagsOf('1.2.3.1.2') },
		];
		const order: string[] = [];
		const original = store.put;
		store.put = async (key, body, options) => {
			order.push(key);
			return original(key, body, options);
		};
		const calls: number[] = [];
		const result = await createTranscoder({
			orthanc: fakeOrthanc(instances),
			store,
			encoder: okEncoder(calls),
			concurrency: 2,
		}).transcodeStudy(STUDY);
		expect(result).toEqual({ status: 'done', instances: 2, skipped: 0 });
		expect(calls.length).toBe(3);
		expect(order.at(-1)).toBe(manifestKey(STUDY));
		expect(await store.exists(frameKey(STUDY, SERIES, '1.2.3.1.1', 2))).toBe(
			true,
		);
		const manifest = await readManifest(store, STUDY);
		expect(manifest?.encoder).toBe(ENCODER_ID);
		expect(manifest?.instances['1.2.3.1.1']).toEqual({
			series: SERIES,
			frames: 2,
		});
	});

	it('leaves unsupported instances as stored, with the reason', async () => {
		const store = memoryObjects();
		const result = await createTranscoder({
			orthanc: fakeOrthanc([
				{
					id: id(1),
					tags: tagsOf('1.2.3.1.1'),
					syntax: '1.2.840.10008.1.2.4.90',
				},
				{
					id: id(2),
					tags: tagsOf('1.2.3.1.2', { PhotometricInterpretation: 'YBR_FULL' }),
				},
			]),
			store,
			encoder: okEncoder(),
			concurrency: 1,
		}).transcodeStudy(STUDY);
		expect(result).toEqual({ status: 'done', instances: 0, skipped: 2 });
		expect((await readManifest(store, STUDY))?.skipped).toEqual({
			'1.2.3.1.1': 'source-compressed',
			'1.2.3.1.2': 'photometric',
		});
	});

	it('marks an instance whose encoding fails, and keeps the others', async () => {
		const store = memoryObjects();
		let n = 0;
		const encoder: Encoder = {
			async encode() {
				n += 1;
				if (n === 1) throw new EncodeError('failed', 'broken');
				return new Uint8Array([0xff, 0x4f, 1, 2]);
			},
		};
		await createTranscoder({
			orthanc: fakeOrthanc([
				{ id: id(1), tags: tagsOf('1.2.3.1.1') },
				{ id: id(2), tags: tagsOf('1.2.3.1.2') },
			]),
			store,
			encoder,
			concurrency: 1,
		}).transcodeStudy(STUDY);
		const manifest = await readManifest(store, STUDY);
		expect(manifest?.skipped).toEqual({ '1.2.3.1.1': 'encode-failed' });
		expect(Object.keys(manifest?.instances ?? {})).toEqual(['1.2.3.1.2']);
	});

	it('refuses a sample that does not fit BitsStored', async () => {
		const store = memoryObjects();
		const calls: number[] = [];
		await createTranscoder({
			orthanc: fakeOrthanc([
				{
					id: id(1),
					tags: tagsOf('1.2.3.1.1', { BitsStored: '4', HighBit: '3' }),
					pixels: new Uint8Array([0, 1, 2, 200]),
				},
			]),
			store,
			encoder: okEncoder(calls),
			concurrency: 1,
		}).transcodeStudy(STUDY);
		expect(calls).toEqual([]);
		expect((await readManifest(store, STUDY))?.skipped).toEqual({
			'1.2.3.1.1': 'encode-failed',
		});
	});

	it('does nothing the second time, and encodes only what is new after an update', async () => {
		const store = memoryObjects();
		const instances: Instance[] = [{ id: id(1), tags: tagsOf('1.2.3.1.1') }];
		const calls: number[] = [];
		const transcoder = createTranscoder({
			orthanc: fakeOrthanc(instances),
			store,
			encoder: okEncoder(calls),
			concurrency: 1,
		});
		await transcoder.transcodeStudy(STUDY);
		expect(await transcoder.transcodeStudy(STUDY)).toEqual({
			status: 'unchanged',
		});
		expect(calls.length).toBe(1);
		instances.push({ id: id(2), tags: tagsOf('1.2.3.1.2') });
		expect(await transcoder.transcodeStudy(STUDY)).toMatchObject({
			status: 'done',
			instances: 2,
		});
		expect(calls.length).toBe(2);
	});

	it('resumes a half-finished job without encoding stored frames again', async () => {
		const store = memoryObjects();
		await store.put(
			frameKey(STUDY, SERIES, '1.2.3.1.1', 1),
			new Uint8Array([0xff, 0x4f, 9, 9]),
		);
		const calls: number[] = [];
		await createTranscoder({
			orthanc: fakeOrthanc([{ id: id(1), tags: tagsOf('1.2.3.1.1') }]),
			store,
			encoder: okEncoder(calls),
			concurrency: 1,
		}).transcodeStudy(STUDY);
		expect(calls).toEqual([]);
		expect(
			Object.keys((await readManifest(store, STUDY))?.instances ?? {}),
		).toEqual(['1.2.3.1.1']);
	});

	it('answers study.ambiguous and encodes nothing when two patients hold the UID', async () => {
		const store = memoryObjects();
		const calls: number[] = [];
		const orthanc = fakeOrthanc([{ id: id(1), tags: tagsOf('1.2.3.1.1') }], 2);
		const result = await createTranscoder({
			orthanc,
			store,
			encoder: okEncoder(calls),
			concurrency: 1,
		}).transcodeStudy(STUDY);
		expect(result).toEqual({ status: 'ambiguous', code: 'study.ambiguous' });
		expect(calls).toEqual([]);
		expect(await readManifest(store, STUDY)).toBeUndefined();
	});

	it('ends quietly when the study is gone, and rethrows an abort', async () => {
		const store = memoryObjects();
		const transcoder = createTranscoder({
			orthanc: fakeOrthanc([], false),
			store,
			encoder: okEncoder(),
			concurrency: 1,
		});
		expect(await transcoder.transcodeStudy(STUDY)).toEqual({ status: 'gone' });
		const controller = new AbortController();
		controller.abort();
		const busy = createTranscoder({
			orthanc: fakeOrthanc([{ id: id(1), tags: tagsOf('1.2.3.1.1') }]),
			store,
			encoder: okEncoder(),
			concurrency: 1,
		});
		await expect(
			busy.transcodeStudy(STUDY, { signal: controller.signal }),
		).rejects.toThrow();
		expect(await readManifest(store, STUDY)).toBeUndefined();
	});
});
