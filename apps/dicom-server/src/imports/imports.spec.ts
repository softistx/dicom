import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
} from 'bun:test';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StudyReceivedEvent } from '../../../../packages/dicom/src/events';
import { createApp } from '../app';
import { SCOPES } from '../auth';
import { memoryEventsState } from '../events/state';
import { createStudyEvents } from '../events/study-events';
import { createMetrics } from '../metrics';
import { startTestIssuer, type TestIssuer } from '../test-issuer';
import { memoryStore } from '../tickets/testing';
import { createTicketService } from '../tickets/tickets';
import { createWorklistStore } from '../worklist';
import { parseArchive } from './archive';
import { readInstanceInfo } from './dicom-read';
import { rewritePatient } from './dicom-rewrite';
import { createImportService } from './service';
import {
	memoryImportLocker,
	memoryImportStore,
	memoryQuarantine,
} from './store';
import { DICOMDIR_STORAGE, dicomFile, type ZipFile, zip } from './testing';

interface Body {
	status?: string;
	code?: string;
	studies?: unknown[];
	errors?: unknown[];
	event?: string;
	importId?: string;
	uploadTicket?: string;
	expiresAt?: string;
	skipped?: Record<string, number>;
}

import { entryBytes, isUnsafeName, readZipDirectory, ZipError } from './zip';

let issuer: TestIssuer;
let tmpDir: string;
beforeAll(async () => {
	issuer = await startTestIssuer();
});
afterAll(() => issuer.stop());
beforeEach(async () => {
	tmpDir = await mkdtemp(join(tmpdir(), 'imports-spec-'));
});

const STUDY_A = '2.25.100';
const STUDY_B = '2.25.200';
const settings = () => ({
	tmpDir,
	maxBytes: 5 * 1024 * 1024,
	maxFiles: 100,
	maxInstanceBytes: 1024 * 1024,
	ticketTtlSeconds: 600,
	retentionSeconds: 86_400,
	uidRoot: '2.25',
});

function setup(overrides: Partial<ReturnType<typeof settings>> = {}) {
	let clock = 1_800_000_000_000;
	const store = memoryImportStore();
	const quarantine = memoryQuarantine();
	const posted: Uint8Array[] = [];
	const jobs = new Map<string, StudyReceivedEvent>();
	let failPosts = 0;
	// Orthanc's studies, keyed by their id; one per (PatientID, StudyInstanceUID) as the posts make them.
	const holdings = new Map<string, { uid: string; patientId: string }>();
	const eventsState = memoryEventsState();
	const service = createImportService({
		store,
		locker: memoryImportLocker(),
		quarantine,
		orthanc: {
			async postInstance(bytes) {
				if (failPosts > 0) {
					failPosts -= 1;
					throw new Error('orthanc down');
				}
				posted.push(bytes);
				const read = readInstanceInfo(bytes);
				if (read.ok) {
					const patientId = read.info.patient.id ?? '';
					const uid = read.info.studyInstanceUid;
					const known = [...holdings.values()].some(
						(one) => one.uid === uid && one.patientId === patientId,
					);
					if (!known) holdings.set(crypto.randomUUID(), { uid, patientId });
				}
				return {
					id: `o-${posted.length}`,
					parentStudy: 's',
					status: 'Success',
				};
			},
			async lookup(uid) {
				return (
					[...holdings.entries()]
						.filter(([, one]) => one.uid === uid)
						// biome-ignore lint/style/useNamingConvention: Orthanc's JSON
						.map(([id]) => ({ ID: id, Type: 'Study' }))
				);
			},
			async getJson<T>(path: string): Promise<T> {
				const hit = holdings.get(path.split('/').pop() ?? '');
				return {
					// biome-ignore lint/style/useNamingConvention: Orthanc's JSON
					PatientMainDicomTags: { PatientID: hit?.patientId },
				} as T;
			},
		},
		events: createStudyEvents({
			queue: {
				async add(data, { id }) {
					if (!jobs.has(id)) jobs.set(id, data);
				},
			},
			state: eventsState,
		}),
		marks: eventsState,
		settings: { ...settings(), ...overrides },
		now: () => clock,
		live: new Map(),
	});
	const app = createApp({
		tickets: createTicketService({ store: memoryStore() }),
		verifier: issuer.verifier,
		metrics: createMetrics(),
		checks: {},
		healthTimeoutMs: 200,
		worklist: createWorklistStore({
			directory: '/nonexistent',
			uidRoot: '2.25',
		}),
		imports: service,
	});
	return {
		app,
		service,
		store,
		quarantine,
		posted,
		jobs,
		holdings,
		eventsState,
		advance: (ms: number) => {
			clock += ms;
		},
		failNextPosts: (count: number) => {
			failPosts = count;
		},
	};
}

type Harness = ReturnType<typeof setup>;

const archive = (files: ZipFile[]) => zip(files);
const twoStudies = () =>
	archive([
		{
			name: 'DICOM/A1',
			data: dicomFile({ studyUid: STUDY_A, sopUid: `${STUDY_A}.1.1` }),
		},
		{
			name: 'DICOM/A2',
			data: dicomFile({ studyUid: STUDY_A, sopUid: `${STUDY_A}.1.2` }),
		},
		{
			name: 'DICOM/B1',
			data: dicomFile({
				studyUid: STUDY_B,
				sopUid: `${STUDY_B}.1.1`,
				modality: 'MR',
			}),
		},
		{ name: 'README.TXT', data: new TextEncoder().encode('hello') },
	]);

async function call(
	h: Harness,
	path: string,
	init: RequestInit & { scope?: string; auth?: string } = {},
) {
	const headers = new Headers(init.headers);
	if (init.auth) headers.set('authorization', init.auth);
	else if (init.scope !== '')
		headers.set(
			'authorization',
			`Bearer ${await issuer.token({ scope: init.scope ?? SCOPES.import })}`,
		);
	return h.app.request(`http://dicom-server${path}`, { ...init, headers });
}

async function create(h: Harness) {
	const response = await call(h, '/v1/imports', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ organizationId: 'org-1', subject: 'user-1' }),
	});
	expect(response.status).toBe(201);
	return (await response.json()) as {
		importId: string;
		uploadTicket: string;
		expiresAt: string;
	};
}

const upload = (
	h: Harness,
	created: { importId: string; uploadTicket: string },
	body: Uint8Array | ReadableStream<Uint8Array>,
	ticket = created.uploadTicket,
) =>
	h.app.request(`http://dicom-server/v1/imports/${created.importId}/content`, {
		method: 'PUT',
		headers: { authorization: `ImportTicket ${ticket}` },
		body: body as BodyInit,
		duplex: 'half',
	} as RequestInit);

const status = async (h: Harness, importId: string) => {
	const response = await call(h, `/v1/imports/${importId}`);
	return {
		code: response.status,
		body: (await response.json()) as Body,
	};
};

const commit = (h: Harness, importId: string, body: unknown) =>
	call(h, `/v1/imports/${importId}/commit`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body),
	});

const leftovers = async () => (await readdir(tmpDir)).length;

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

describe('the zip reader', () => {
	const file = (bytes: Uint8Array) => new Blob([bytes as BlobPart]);
	const limits = { maxBytes: 1024 * 1024, maxFiles: 10 };

	it('flags unsafe names', () => {
		for (const name of ['../a', 'a/../../b', '/a', 'C:/a', 'a\\b', 'a\0b', ''])
			expect(isUnsafeName(name)).toBe(true);
		for (const name of ['a', 'DICOM/IM0001', 'a/b/c.dcm', '..a'])
			expect(isUnsafeName(name)).toBe(false);
	});

	it('refuses what is not a zip, and zip64 or multi-disk markers', async () => {
		await expect(
			readZipDirectory(file(new Uint8Array(10)), limits),
		).rejects.toBeInstanceOf(ZipError);
		await expect(
			readZipDirectory(file(new TextEncoder().encode('x'.repeat(500))), limits),
		).rejects.toMatchObject({ code: 'import.unreadable' });
		const bytes = zip([{ name: 'a', data: new Uint8Array(4) }]);
		const view = new DataView(bytes.buffer);
		view.setUint16(bytes.length - 12, 0xffff, true); // total entries: the zip64 marker
		view.setUint16(bytes.length - 14, 0xffff, true);
		await expect(readZipDirectory(file(bytes), limits)).rejects.toMatchObject({
			code: 'import.unreadable',
		});
	});

	it('refuses more entries than allowed and more declared bytes than allowed', async () => {
		const many = zip(
			Array.from({ length: 3 }, (_, n) => ({
				name: `f${n}`,
				data: new Uint8Array(4),
			})),
		);
		await expect(
			readZipDirectory(file(many), { ...limits, maxFiles: 2 }),
		).rejects.toMatchObject({
			code: 'import.too-large',
		});
		const big = zip([{ name: 'a', data: new Uint8Array(100) }]);
		await expect(
			readZipDirectory(file(big), { ...limits, maxBytes: 50 }),
		).rejects.toMatchObject({
			code: 'import.too-large',
		});
	});

	it('inflates an entry and verifies its size and checksum', async () => {
		const data = new TextEncoder().encode('abc'.repeat(100));
		for (const method of [0, 8] as const) {
			const bytes = file(zip([{ name: 'a', data, method }]));
			const directory = await readZipDirectory(bytes, limits);
			const entry = directory.entries[0] as (typeof directory.entries)[number];
			const parts: Uint8Array[] = [];
			for await (const chunk of entryBytes(bytes, entry, directory.dataLimit))
				parts.push(chunk);
			expect(Buffer.concat(parts).equals(Buffer.from(data))).toBe(true);
		}
		const bad = file(zip([{ name: 'a', data, badCrc: true }]));
		const directory = await readZipDirectory(bad, limits);
		await expect(
			(async () => {
				for await (const _ of entryBytes(
					bad,
					directory.entries[0] as (typeof directory.entries)[number],
					directory.dataLimit,
				));
			})(),
		).rejects.toMatchObject({ code: 'import.unreadable' });
	});

	it('parseArchive stores only instances and names the studies', async () => {
		const quarantine = memoryQuarantine();
		const parsed = await parseArchive(
			file(twoStudies()),
			'imp-1',
			{ maxBytes: 1024 * 1024, maxFiles: 10, maxInstanceBytes: 1024 * 1024 },
			quarantine,
		);
		expect(parsed.instances).toHaveLength(3);
		expect(parsed.skipped.notDicom).toBe(1);
		expect(quarantine.objects.size).toBe(3);
	});
});

describe('the DICOM reader and the patient rewrite', () => {
	it('reads the identity fields of an instance', () => {
		const read = readInstanceInfo(
			dicomFile({ studyUid: STUDY_A, sopUid: `${STUDY_A}.1` }),
		);
		expect(read.ok).toBe(true);
		if (read.ok) {
			expect(read.info.studyInstanceUid).toBe(STUDY_A);
			expect(read.info.patient.id).toBe('ORIG-1');
		}
	});

	it('rejects a file without the DICM prefix', () => {
		const read = readInstanceInfo(
			new TextEncoder().encode('just text'.repeat(40)),
		);
		expect(read).toEqual({ ok: false, reason: 'not-dicom' });
	});

	it('survives truncated and random heads without throwing', () => {
		const good = dicomFile({ studyUid: STUDY_A, sopUid: `${STUDY_A}.1` });
		for (let cut = 0; cut < good.length; cut += 7)
			readInstanceInfo(good.subarray(0, cut));
		const noise = crypto.getRandomValues(new Uint8Array(512));
		noise.set(new TextEncoder().encode('DICM'), 128);
		expect(() => readInstanceInfo(noise)).not.toThrow();
	});

	it('replaces the patient id and keeps the original in Original Attributes Sequence', () => {
		const source = dicomFile({ studyUid: STUDY_A, sopUid: `${STUDY_A}.1` });
		const out = rewritePatient(
			source,
			{ id: 'NEW-9', issuer: 'hospital' },
			new Date('2026-12-14T10:00:00Z'),
		);
		const reread = readInstanceInfo(out);
		expect(reread.ok && reread.info.patient.id).toBe('NEW-9');
		const text = new TextDecoder('latin1').decode(out);
		expect(text).toContain('ORIG-1');
		expect(text).toContain('hospital');
		// Pixel data and the study identity are untouched.
		expect(reread.ok && reread.info.studyInstanceUid).toBe(STUDY_A);
	});
});

describe('authentication', () => {
	it('needs the dicom:import scope on every management route', async () => {
		const h = setup();
		const wrong = await call(h, '/v1/imports', {
			method: 'POST',
			scope: SCOPES.worklist,
			body: JSON.stringify({ organizationId: 'o', subject: 's' }),
			headers: { 'content-type': 'application/json' },
		});
		expect(wrong.status).toBe(403);
		const none = await h.app.request('http://dicom-server/v1/imports/x', {
			method: 'GET',
		});
		expect(none.status).toBe(401);
	});

	it('answers one 401 for a wrong ticket, a missing import and another import ticket', async () => {
		const h = setup();
		const one = await create(h);
		const two = await create(h);
		const bad = await upload(h, one, twoStudies(), `${one.importId}.nope`);
		const other = await upload(h, one, twoStudies(), two.uploadTicket);
		const missing = await h.app.request(
			'http://dicom-server/v1/imports/00000000-0000-0000-0000-000000000000/content',
			{
				method: 'PUT',
				headers: { authorization: 'ImportTicket x.y' },
				body: twoStudies() as BodyInit,
			},
		);
		expect(bad.status).toBe(401);
		expect(other.status).toBe(401);
		expect(missing.status).toBe(401);
		expect(await bad.text()).toBe(await missing.text());
		expect(bad.headers.get('www-authenticate')).toBe('ImportTicket');
	});

	it('refuses an expired ticket and a second upload', async () => {
		const h = setup();
		const created = await create(h);
		h.advance(601_000);
		expect((await upload(h, created, twoStudies())).status).toBe(401);
		const fresh = await create(h);
		expect((await upload(h, fresh, twoStudies())).status).toBe(200);
		expect((await upload(h, fresh, twoStudies())).status).toBe(409);
	});

	it('does not take a management bearer token on the content route', async () => {
		const h = setup();
		const created = await create(h);
		const response = await h.app.request(
			`http://dicom-server/v1/imports/${created.importId}/content`,
			{
				method: 'PUT',
				headers: {
					authorization: `Bearer ${await issuer.token({ scope: SCOPES.import })}`,
				},
				body: twoStudies() as BodyInit,
			},
		);
		expect(response.status).toBe(401);
	});
});

describe('when imports are not configured', () => {
	it('answers 503 import.unavailable', async () => {
		const app = createApp({
			tickets: createTicketService({ store: memoryStore() }),
			verifier: issuer.verifier,
			metrics: createMetrics(),
			checks: {},
			healthTimeoutMs: 200,
			worklist: createWorklistStore({
				directory: '/nonexistent',
				uidRoot: '2.25',
			}),
		});
		const response = await app.request('http://dicom-server/v1/imports', {
			method: 'POST',
			headers: {
				authorization: `Bearer ${await issuer.token({ scope: SCOPES.import })}`,
				'content-type': 'application/json',
			},
			body: JSON.stringify({ organizationId: 'o', subject: 's' }),
		});
		expect(response.status).toBe(503);
	});
});

afterAll(async () => {
	await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
});
