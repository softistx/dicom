import { describe, expect, it } from 'bun:test';
import {
	archive,
	commit,
	create,
	leftovers,
	STUDY_A,
	setup,
	status,
	upload,
	useImportHarness,
} from './harness';
import { DICOMDIR_STORAGE, dicomFile } from './testing';

useImportHarness();

describe('hostile archives', () => {
	const instance = (n: number) =>
		dicomFile({ studyUid: STUDY_A, sopUid: `${STUDY_A}.${n}` });

	it('skips zip-slip names, absolute paths, backslashes and symlinks, and counts them', async () => {
		const h = setup();
		const created = await create(h);
		await upload(
			h,
			created,
			archive([
				{ name: '../../etc/evil', data: instance(1) },
				{ name: '/abs/evil', data: instance(2) },
				{ name: 'C:\\evil', data: instance(3) },
				{
					name: 'link',
					data: new TextEncoder().encode('/etc/passwd'),
					symlink: true,
				},
				{ name: 'fine', data: instance(4) },
			]),
		);
		const { body } = await status(h, created.importId);
		expect(body.skipped?.['unsafeName']).toBe(3);
		expect(body.skipped?.['symlink']).toBe(1);
		expect(
			(body.studies as { instanceCount: number }[])[0]?.instanceCount,
		).toBe(1);
		// Nothing was written under an archive name: only the spool dir, now empty.
		expect(await leftovers()).toBe(0);
	});

	it('skips encrypted entries and a corrupt checksum, and counts them', async () => {
		const h = setup();
		const created = await create(h);
		await upload(
			h,
			created,
			archive([
				{ name: 'enc', data: instance(1), encrypted: true },
				{ name: 'crc', data: instance(2), badCrc: true },
				{ name: 'fine', data: instance(3) },
			]),
		);
		const { body } = await status(h, created.importId);
		expect(body.skipped?.['encrypted']).toBe(1);
		expect(body.skipped?.['corrupt']).toBe(1);
		expect(
			(body.studies as { instanceCount: number }[])[0]?.instanceCount,
		).toBe(1);
		expect(h.quarantine.objects.size).toBe(2); // the fine one and the manifest
	});

	it('skips a DICOMDIR and counts it', async () => {
		const h = setup();
		const created = await create(h);
		await upload(
			h,
			created,
			archive([
				{
					name: 'DICOMDIR',
					data: dicomFile({
						studyUid: STUDY_A,
						sopUid: '2.25.9',
						mediaStorage: DICOMDIR_STORAGE,
					}),
				},
				{ name: 'IM1', data: instance(1) },
			]),
		);
		const { body } = await status(h, created.importId);
		expect(body.skipped?.['dicomdir']).toBe(1);
		expect(body.studies).toHaveLength(1);
	});

	it('skips duplicates of the same instance', async () => {
		const h = setup();
		const created = await create(h);
		await upload(
			h,
			created,
			archive([
				{ name: 'a', data: instance(1) },
				{ name: 'b', data: instance(1) },
			]),
		);
		const { body } = await status(h, created.importId);
		expect(body.skipped?.['duplicate']).toBe(1);
		expect(
			(body.studies as { instanceCount: number }[])[0]?.instanceCount,
		).toBe(1);
	});

	it('reports a study whose instances name different patients', async () => {
		const h = setup();
		const created = await create(h);
		await upload(
			h,
			created,
			archive([
				{
					name: 'a',
					data: dicomFile({
						studyUid: STUDY_A,
						sopUid: `${STUDY_A}.1`,
						patientId: 'P1',
					}),
				},
				{
					name: 'b',
					data: dicomFile({
						studyUid: STUDY_A,
						sopUid: `${STUDY_A}.2`,
						patientId: 'P2',
					}),
				},
			]),
		);
		const { body } = await status(h, created.importId);
		const first = (
			body.errors as { code: string; studyInstanceUid: string }[]
		)[0];
		expect(first?.code).toBe('import.patient-mismatch');
		expect(first?.studyInstanceUid).toBe(STUDY_A);
		const refused = await commit(h, created.importId, {
			studyInstanceUids: [STUDY_A],
			patient: { id: 'NEW-9', issuer: null },
		});
		expect(refused.status).toBe(422);
		expect(h.jobs.size).toBe(0);
	});
});
