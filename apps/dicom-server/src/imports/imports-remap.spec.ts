import { describe, expect, it } from 'bun:test';
import {
	archive,
	commit,
	create,
	STUDY_A,
	setup,
	status,
	twoStudies,
	upload,
	useImportHarness,
} from './harness';
import { readInstanceInfo } from './instance-info';
import { dicomFile } from './testing';

useImportHarness();

describe('the import lifecycle', () => {
	it('remaps a study UID that Orthanc holds for another patient, consistently within the import', async () => {
		const h = setup();
		const one = () =>
			archive([
				{
					name: 'A1',
					data: dicomFile({ studyUid: STUDY_A, sopUid: `${STUDY_A}.1.1` }),
				},
				{
					name: 'A2',
					data: dicomFile({ studyUid: STUDY_A, sopUid: `${STUDY_A}.1.2` }),
				},
			]);
		const first = await create(h);
		await upload(h, first, one());
		const firstDone = await commit(h, first.importId, {
			studyInstanceUids: [STUDY_A],
			patient: { id: 'P-1', issuer: null },
		});
		expect(firstDone.status).toBe(200);
		// No collision: the first patient keeps the original UID.
		expect([...h.jobs.values()][0]?.studyInstanceUid).toBe(STUDY_A);
		expect(await h.eventsState.isImporting(STUDY_A)).toBe(false);

		const second = await create(h);
		await upload(h, second, one());
		const secondDone = await commit(h, second.importId, {
			studyInstanceUids: [STUDY_A],
			patient: { id: 'P-2', issuer: null },
		});
		expect(secondDone.status).toBe(200);
		const events = [...h.jobs.values()];
		expect(events).toHaveLength(2);
		const remapped = events[1]?.studyInstanceUid as string;
		expect(remapped).not.toBe(STUDY_A);
		expect(remapped.startsWith('2.25.')).toBe(true);
		expect(remapped.length).toBeLessThanOrEqual(64);
		// Orthanc now holds two studies, one per patient.
		const held = [...h.holdings.values()].filter((one) =>
			[STUDY_A, remapped].includes(one.uid),
		);
		expect(held.map((one) => [one.uid, one.patientId])).toEqual([
			[STUDY_A, 'P-1'],
			[remapped, 'P-2'],
		]);
		// Every instance of the import moved to the same new study, with new SOP UIDs.
		const posted = h.posted.slice(2).map((bytes) => {
			const read = readInstanceInfo(bytes);
			return read.ok ? read.info : undefined;
		});
		expect(posted.map((info) => info?.studyInstanceUid)).toEqual([
			remapped,
			remapped,
		]);
		expect(new Set(posted.map((info) => info?.sopInstanceUid)).size).toBe(2);
		for (const info of posted)
			expect(info?.sopInstanceUid).not.toStartWith(STUDY_A);
		// The originals stay in Original Attributes Sequence.
		const text = new TextDecoder('latin1').decode(h.posted[2]);
		expect(text).toContain(STUDY_A);
		// The status and the commit result carry the new UID.
		const { body } = await status(h, second.importId);
		const studies = body.studies as unknown as Record<string, unknown>[];
		expect(studies[0]?.['studyInstanceUid']).toBe(remapped);
		expect(studies[0]?.['originalStudyInstanceUid']).toBe(STUDY_A);
		expect(await h.eventsState.isImporting(remapped)).toBe(false);
	});

	it('clears the importing mark when the commit fails', async () => {
		const h = setup();
		const created = await create(h);
		await upload(h, created, twoStudies());
		h.failNextPosts(1);
		const failed = await commit(h, created.importId, {
			studyInstanceUids: [STUDY_A],
			patient: { id: 'P-1', issuer: null },
		});
		expect(failed.status).toBeGreaterThanOrEqual(502);
		expect(await h.eventsState.isImporting(STUDY_A)).toBe(false);
	});
});
