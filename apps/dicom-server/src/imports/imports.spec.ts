import { describe, expect, it } from 'bun:test';
import {
	archive,
	call,
	commit,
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

useImportHarness();

describe('the import lifecycle', () => {
	it('creates, uploads, lists the studies, commits and cleans up', async () => {
		const h = setup();
		const created = await create(h);
		expect(created.uploadTicket.startsWith(`${created.importId}.`)).toBe(true);
		expect((await status(h, created.importId)).body.status).toBe('uploading');

		const put = await upload(h, created, twoStudies());
		expect(put.status).toBe(200);
		const { body } = await status(h, created.importId);
		expect(body.status).toBe('parsed');
		expect(body.studies).toEqual([
			{
				studyInstanceUid: STUDY_A,
				dicomPatient: {
					id: 'ORIG-1',
					name: 'DOE^JANE',
					birthDate: '1980-02-03',
					sex: 'F',
				},
				studyDate: '2026-01-01',
				modalities: ['CT'],
				description: 'CHEST',
				instanceCount: 2,
			},
			{
				studyInstanceUid: STUDY_B,
				dicomPatient: {
					id: 'ORIG-1',
					name: 'DOE^JANE',
					birthDate: '1980-02-03',
					sex: 'F',
				},
				studyDate: '2026-01-01',
				modalities: ['MR'],
				description: 'CHEST',
				instanceCount: 1,
			},
		]);
		expect(body.skipped?.['notDicom']).toBe(1);
		expect(await leftovers()).toBe(0);

		const done = await commit(h, created.importId, {
			studyInstanceUids: [STUDY_A],
			patient: { id: 'NEW-9', issuer: 'hospital' },
		});
		expect(done.status).toBe(200);
		expect(h.posted).toHaveLength(2);
		// The new identity is in the stored files, the original in Original Attributes Sequence.
		const text = new TextDecoder('latin1').decode(h.posted[0]);
		expect(text).toContain('NEW-9');
		expect(text).toContain('ORIG-1');
		expect([...h.jobs.values()]).toHaveLength(1);
		const event = [...h.jobs.values()][0];
		expect(event?.source).toBe('import');
		expect(event?.studyInstanceUid).toBe(STUDY_A);
		expect(event?.instanceCount).toBe(2);
		// Quarantine is empty: the unselected study is discarded with the rest.
		expect(h.quarantine.objects.size).toBe(0);
		expect(await leftovers()).toBe(0);

		const again = await commit(h, created.importId, {
			studyInstanceUids: [STUDY_A],
			patient: { id: 'NEW-9', issuer: 'hospital' },
		});
		expect(again.status).toBe(200);
		expect(h.posted).toHaveLength(2);
		expect(h.jobs.size).toBe(1);
	});

	it('refuses a commit for a study that is not in the import', async () => {
		const h = setup();
		const created = await create(h);
		await upload(h, created, twoStudies());
		const response = await commit(h, created.importId, {
			studyInstanceUids: ['2.25.999'],
			patient: { id: 'P', issuer: null },
		});
		expect(response.status).toBe(422);
		expect(((await response.json()) as { code?: string }).code).toBe(
			'import.unknown-study',
		);
		expect(h.posted).toHaveLength(0);
	});

	it('returns to parsed when Orthanc fails, and a retry finishes the commit once', async () => {
		const h = setup();
		const created = await create(h);
		await upload(h, created, twoStudies());
		h.failNextPosts(1);
		const body = {
			studyInstanceUids: [STUDY_A, STUDY_B],
			patient: { id: 'NEW-9', issuer: null },
		};
		const failed = await commit(h, created.importId, body);
		expect(failed.status).toBeGreaterThanOrEqual(502);
		expect((await status(h, created.importId)).body.status).toBe('parsed');
		expect(h.jobs.size).toBe(0);
		const retried = await commit(h, created.importId, body);
		expect(retried.status).toBe(200);
		expect(h.jobs.size).toBe(2);
	});

	it('aborts an import and leaves nothing behind', async () => {
		const h = setup();
		const created = await create(h);
		await upload(h, created, twoStudies());
		expect(h.quarantine.objects.size).toBeGreaterThan(0);
		const response = await call(h, `/v1/imports/${created.importId}`, {
			method: 'DELETE',
		});
		expect(response.status).toBe(204);
		expect(h.quarantine.objects.size).toBe(0);
		expect(h.store.records.size).toBe(0);
		expect((await status(h, created.importId)).code).toBe(404);
		expect(await leftovers()).toBe(0);
	});

	it('purges an uncommitted import after 24 hours and sweeps orphans', async () => {
		const h = setup();
		const created = await create(h);
		await upload(h, created, twoStudies());
		h.advance(23 * 3600_000);
		expect(await h.service.sweep()).toEqual({ expired: 0, orphans: 0 });
		h.advance(2 * 3600_000);
		expect((await h.service.sweep()).expired).toBe(1);
		expect(h.quarantine.objects.size).toBe(0);
		expect(h.store.records.size).toBe(0);
	});

	it('keeps a committed import past 24 hours so a retry gets the same answer', async () => {
		const h = setup();
		const created = await create(h);
		await upload(h, created, twoStudies());
		const body = {
			studyInstanceUids: [STUDY_A],
			patient: { id: 'NEW-9', issuer: null },
		};
		const first = await commit(h, created.importId, body);
		expect(first.status).toBe(200);
		h.advance(48 * 3600_000);
		expect((await h.service.sweep()).expired).toBe(0);
		const again = await commit(h, created.importId, body);
		expect(again.status).toBe(200);
	});

	it('fails an upload with no DICOM in it, and cleans every file', async () => {
		const h = setup();
		const created = await create(h);
		const response = await upload(
			h,
			created,
			archive([{ name: 'a.txt', data: new TextEncoder().encode('no') }]),
		);
		expect(response.status).toBe(422);
		expect(((await response.json()) as { code?: string }).code).toBe(
			'import.unreadable',
		);
		expect((await status(h, created.importId)).body.status).toBe('failed');
		expect(h.quarantine.objects.size).toBe(0);
		expect(await leftovers()).toBe(0);
	});

	it('fails a body that is not a zip', async () => {
		const h = setup();
		const created = await create(h);
		const response = await upload(
			h,
			created,
			new TextEncoder().encode('x'.repeat(100)),
		);
		expect(response.status).toBe(422);
		expect(await leftovers()).toBe(0);
	});
});
