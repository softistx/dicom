/** The import service over in-memory adapters and a fake Orthanc, shared by the import specs. */
import { afterAll, beforeAll, beforeEach, expect } from 'bun:test';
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
import { readInstanceInfo } from './dicom-read';
import { createImportService } from './service';
import {
	type ImportLocker,
	memoryImportLocker,
	memoryImportStore,
	memoryQuarantine,
} from './store';
import { dicomFile, type ZipFile, zip } from './testing';

export interface Body {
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

let issuer: TestIssuer;
let tmpDir: string;

/** Call once at the top of a spec: a test issuer for the file, a fresh spool per test. */
export function useImportHarness(): void {
	beforeAll(async () => {
		issuer = await startTestIssuer();
	});
	afterAll(async () => {
		issuer.stop();
		await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
	});
	beforeEach(async () => {
		tmpDir = await mkdtemp(join(tmpdir(), 'imports-spec-'));
	});
}

export const testIssuer = () => issuer;
export const spoolDirectory = () => tmpDir;

export const STUDY_A = '2.25.100';
export const STUDY_B = '2.25.200';
export const settings = () => ({
	tmpDir,
	maxBytes: 5 * 1024 * 1024,
	maxFiles: 100,
	maxInstanceBytes: 1024 * 1024,
	ticketTtlSeconds: 600,
	retentionSeconds: 86_400,
	uidRoot: '2.25',
});

export interface Hooks {
	/** Runs before the fake Orthanc takes an instance; throwing fails that post. */
	readonly beforePost?: (bytes: Uint8Array) => Promise<void> | void;
	readonly studyLocker?: ImportLocker;
}

export function setup(
	overrides: Partial<ReturnType<typeof settings>> = {},
	hooks: Hooks = {},
) {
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
		studyLocker: hooks.studyLocker ?? memoryImportLocker(),
		quarantine,
		orthanc: {
			async postInstance(bytes) {
				if (failPosts > 0) {
					failPosts -= 1;
					throw new Error('orthanc down');
				}
				await hooks.beforePost?.(bytes);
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

export type Harness = ReturnType<typeof setup>;

export const archive = (files: ZipFile[]) => zip(files);
export const twoStudies = () =>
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

export async function call(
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

export async function create(h: Harness) {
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

export const upload = (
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

export const status = async (h: Harness, importId: string) => {
	const response = await call(h, `/v1/imports/${importId}`);
	return {
		code: response.status,
		body: (await response.json()) as Body,
	};
};

export const commit = (h: Harness, importId: string, body: unknown) =>
	call(h, `/v1/imports/${importId}/commit`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body),
	});

export const leftovers = async () => (await readdir(tmpDir)).length;
