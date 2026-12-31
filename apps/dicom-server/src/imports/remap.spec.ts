import { describe, expect, it } from 'bun:test';
import { RedisError } from '@softistx/redis';
import { readFileMeta } from './dicom-read';
import { rewritePatient } from './dicom-rewrite';
import {
	archive,
	commit,
	create,
	type Harness,
	STUDY_A,
	setup,
	status,
	upload,
	useImportHarness,
} from './harness';
import { readInstanceInfo } from './instance-info';
import { dicomFile } from './testing';

useImportHarness();

const oneStudy = () =>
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

async function staged(h: Harness) {
	const created = await create(h);
	await upload(h, created, oneStudy());
	return created.importId;
}

const commitFor = (h: Harness, importId: string, patientId: string) =>
	commit(h, importId, {
		studyInstanceUids: [STUDY_A],
		patient: { id: patientId, issuer: null },
	});

const storedUids = (h: Harness) =>
	h.posted.map((bytes) => {
		const read = readInstanceInfo(bytes);
		if (!read.ok) throw new Error('unreadable post');
		return [read.info.studyInstanceUid, read.info.sopInstanceUid];
	});

/** The file meta's SOP Instance UID, and its group length against what it spans. */
function fileMeta(bytes: Uint8Array) {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const { datasetStart } = readFileMeta(bytes).meta;
	// (0002,0000) UL, the first element after the preamble and "DICM".
	const declared = view.getUint32(132 + 8, true);
	let at = 132;
	let sop = '';
	while (at < datasetStart) {
		const element = view.getUint16(at + 2, true);
		const length = view.getUint16(at + 6, true);
		if (element === 0x0003)
			sop = new TextDecoder()
				.decode(bytes.subarray(at + 8, at + 8 + length))
				.replace(/\0+$/, '');
		at += 8 + length;
	}
	return { sop, declared, actual: datasetStart - (132 + 12) };
}

describe('the file meta of a remapped instance', () => {
	it.each([
		['longer', '2.25.123456789012345678901234567890'],
		['shorter', '2.25.1'],
	])('names the new SOP UID and keeps the group length true (%s)', (_, sop) => {
		const out = rewritePatient(
			dicomFile({ studyUid: STUDY_A, sopUid: `${STUDY_A}.1.1` }),
			{ id: 'NEW-9', issuer: null },
			new Date('2026-12-14T10:00:00Z'),
			{ study: '2.25.7', series: '2.25.8', sop },
		);
		const meta = fileMeta(out);
		const read = readInstanceInfo(out);
		expect(read.ok && read.info.sopInstanceUid).toBe(sop);
		expect(meta.sop).toBe(sop);
		expect(meta.declared).toBe(meta.actual);
	});
});

describe('a commit sent again after a failure', () => {
	it('lands on the same UIDs and announces the study once', async () => {
		let posts = 0;
		let failAt = 0;
		const h = setup(
			{},
			{
				beforePost: () => {
					posts += 1;
					if (posts === failAt) throw new Error('orthanc down');
				},
			},
		);
		expect((await commitFor(h, await staged(h), 'P-1')).status).toBe(200);
		const second = await staged(h);
		// The second instance of the remapped study fails.
		failAt = posts + 2;
		expect((await commitFor(h, second, 'P-2')).status).toBe(503);
		expect((await commitFor(h, second, 'P-2')).status).toBe(200);

		const [, , failed, ...again] = storedUids(h);
		expect(again).toHaveLength(2);
		expect(again[0]).toEqual(failed as string[]);
		expect(again[0]?.[0]).not.toBe(STUDY_A);
		expect([...h.jobs.values()].map((job) => job.studyInstanceUid)).toEqual([
			STUDY_A,
			again[0]?.[0] as string,
		]);
		// One study per patient, and no third one from the retry.
		expect([...h.holdings.values()].map((one) => one.patientId)).toEqual([
			'P-1',
			'P-2',
		]);
	});
});

describe('the importing mark', () => {
	it('is set before the first instance is posted', async () => {
		const marked: boolean[] = [];
		const h: Harness = setup(
			{},
			{
				beforePost: async () => {
					marked.push(await h.eventsState.isImporting(STUDY_A));
				},
			},
		);
		expect((await commitFor(h, await staged(h), 'P-1')).status).toBe(200);
		expect(marked).toEqual([true, true]);
		expect(await h.eventsState.isImporting(STUDY_A)).toBe(false);
	});
});

describe('two commits of one study UID', () => {
	it('keeps the UID for one patient only, when both are sent at once', async () => {
		const h = setup({}, { beforePost: () => Bun.sleep(5) });
		const first = await staged(h);
		const second = await staged(h);
		const answers = await Promise.all([
			commitFor(h, first, 'P-1'),
			commitFor(h, second, 'P-2'),
		]);
		expect(answers.map((one) => one.status)).toEqual([200, 200]);
		const uids = [...h.holdings.values()].map((one) => one.uid);
		expect(uids).toHaveLength(2);
		expect(new Set(uids).size).toBe(2);
		expect(uids).toContain(STUDY_A);
	});

	it('answers 409 import.busy when the lock stays held, and stores nothing', async () => {
		const h = setup(
			{},
			{
				studyLocker: {
					run: async (key) => {
						throw new RedisError('LOCK_HELD', key, 'held');
					},
				},
			},
		);
		const importId = await staged(h);
		const answer = await commitFor(h, importId, 'P-1');
		expect(answer.status).toBe(409);
		expect(((await answer.json()) as { code: string }).code).toBe(
			'import.busy',
		);
		expect(h.posted).toHaveLength(0);
		expect((await status(h, importId)).body.status).toBe('parsed');
	});

	it('succeeds when the lease ran out after the study was stored', async () => {
		const h = setup(
			{},
			{
				studyLocker: {
					run: async (key, work) => {
						await work();
						throw new RedisError('LOCK_LOST', key, 'expired');
					},
				},
			},
		);
		expect((await commitFor(h, await staged(h), 'P-1')).status).toBe(200);
		expect(h.jobs.size).toBe(1);
	});
});
