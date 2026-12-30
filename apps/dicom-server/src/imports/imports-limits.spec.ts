import { describe, expect, it } from 'bun:test';
import {
	archive,
	create,
	leftovers,
	STUDY_A,
	STUDY_B,
	setup,
	status,
	twoStudies,
	upload,
	useImportHarness,
} from './harness';
import { dicomFile } from './testing';

useImportHarness();

describe('caps are enforced while streaming', () => {
	it('refuses an upload larger than the cap with import.too-large and keeps no file', async () => {
		const h = setup({ maxBytes: 4096 });
		const created = await create(h);
		const big = archive([
			{
				name: 'a',
				data: dicomFile({
					studyUid: STUDY_A,
					sopUid: `${STUDY_A}.1`,
					pixelBytes: 20_000,
				}),
				method: 0,
			},
		]);
		// No Content-Length: the cap is hit as the body streams.
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(big);
				controller.close();
			},
		});
		const response = await upload(h, created, stream);
		expect(response.status).toBe(413);
		expect(((await response.json()) as { code?: string }).code).toBe(
			'import.too-large',
		);
		expect(await leftovers()).toBe(0);
		expect(h.quarantine.objects.size).toBe(0);
	});

	it('refuses a declared Content-Length over the cap before reading', async () => {
		const h = setup({ maxBytes: 4096 });
		const created = await create(h);
		const response = await upload(
			h,
			created,
			archive([
				{
					name: 'a',
					data: dicomFile({
						studyUid: STUDY_A,
						sopUid: `${STUDY_A}.1`,
						pixelBytes: 20_000,
					}),
					method: 0,
				},
			]),
		);
		expect(response.status).toBe(413);
	});

	it('refuses an archive that lists too many files', async () => {
		const h = setup({ maxFiles: 2 });
		const created = await create(h);
		const response = await upload(h, created, twoStudies());
		expect(response.status).toBe(413);
		expect(await leftovers()).toBe(0);
	});

	it('refuses a zip bomb: an entry that inflates past its declared size', async () => {
		const h = setup();
		const created = await create(h);
		const data = dicomFile({
			studyUid: STUDY_A,
			sopUid: `${STUDY_A}.1`,
			pixelBytes: 200_000,
		});
		const response = await upload(
			h,
			created,
			archive([{ name: 'bomb', data, declaredSize: 2000 }]),
		);
		expect(response.status).toBe(413);
		expect(h.quarantine.objects.size).toBe(0);
		expect(await leftovers()).toBe(0);
	});

	it('skips an instance over the per-instance cap', async () => {
		const h = setup({ maxInstanceBytes: 5000 });
		const created = await create(h);
		await upload(
			h,
			created,
			archive([
				{
					name: 'big',
					data: dicomFile({
						studyUid: STUDY_A,
						sopUid: `${STUDY_A}.1`,
						pixelBytes: 20_000,
					}),
				},
				{
					name: 'ok',
					data: dicomFile({ studyUid: STUDY_B, sopUid: `${STUDY_B}.1` }),
				},
			]),
		);
		const { body } = await status(h, created.importId);
		expect(body.skipped?.['oversized']).toBe(1);
		expect(body.studies).toHaveLength(1);
	});
});
