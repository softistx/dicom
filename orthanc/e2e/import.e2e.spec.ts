/**
 * Compose e2e for the CD / zip import (slice 9). Heavy: it builds the Orthanc
 * image and boots Orthanc, MinIO and Redis. Run it on a quiet machine with
 * `bun run test:import`; the root `test` script leaves it out.
 *
 * A small synthetic zip (generated here, no patient data) goes through the real
 * routes: create, upload into quarantine in MinIO, status, commit into Orthanc
 * with a rewritten patient identity, and an abort that leaves nothing behind.
 * The import service runs in this process against the real Orthanc REST
 * account, Redis and MinIO.
 *
 * Own compose project (`dicom-imp-e2e`), own ports, random credentials. The
 * project is stopped at the end, its volumes kept.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { RedisClient } from 'bun';
import { createApp } from '../../apps/dicom-server/src/app';
import { SCOPES } from '../../apps/dicom-server/src/auth';
import { memoryEventsState } from '../../apps/dicom-server/src/events/state';
import { createStudyEvents } from '../../apps/dicom-server/src/events/study-events';
import { createImportService } from '../../apps/dicom-server/src/imports/service';
import {
	redisImportLocker,
	redisImportStore,
	redisStudyLocker,
	s3Quarantine,
} from '../../apps/dicom-server/src/imports/store';
import { dicomFile, zip } from '../../apps/dicom-server/src/imports/testing';
import { createMetrics } from '../../apps/dicom-server/src/metrics';
import { createObjects } from '../../apps/dicom-server/src/objects';
import { createOrthancClient } from '../../apps/dicom-server/src/orthanc';
import {
	startTestIssuer,
	type TestIssuer,
} from '../../apps/dicom-server/src/test-issuer';
import { memoryStore } from '../../apps/dicom-server/src/tickets/testing';
import { createTicketService } from '../../apps/dicom-server/src/tickets/tickets';
import { createWorklistStore } from '../../apps/dicom-server/src/worklist';
import type { StudyReceivedEvent } from '../../packages/dicom/src/events';

const root = resolve(import.meta.dir, '../..');
const project = 'dicom-imp-e2e';
const orthancUrl = 'http://127.0.0.1:18043';
const redisUrl = 'redis://127.0.0.1:16380';
const minioUrl = 'http://127.0.0.1:19200';
const restUser = 'dicom-server';
const restPassword = randomBytes(18).toString('hex');
const minioUser = 'e2e-minio';
const minioPassword = randomBytes(18).toString('hex');
const S1 = '1.2.826.0.1.3680043.10.1140.1';
const S2 = '1.2.826.0.1.3680043.10.1140.2';

const env = {
	...process.env,
	...Object.fromEntries([
		['COMPOSE_PROJECT_NAME', project],
		['DICOM_PORT', '14344'],
		['MINIO_API_PORT', '19200'],
		['MINIO_CONSOLE_PORT', '19201'],
		['MINIO_ROOT_USER', minioUser],
		['MINIO_ROOT_PASSWORD', minioPassword],
		['ORTHANC_REST_USER', restUser],
		['ORTHANC_REST_PASSWORD', restPassword],
		['ORTHANC_AET', 'DICOMHUB'],
		['ACCEPTED_AE_TITLES', JSON.stringify({})],
	]),
};

async function run(cmd: string[], opts: { allowFail?: boolean } = {}) {
	const proc = Bun.spawn(cmd, {
		cwd: root,
		env,
		stdout: 'pipe',
		stderr: 'pipe',
	});
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	if (code !== 0 && !opts.allowFail)
		throw new Error(`${cmd.join(' ')} exited ${code}\n${stdout}\n${stderr}`);
	return { code, stdout, stderr };
}

const compose = (...args: string[]) => [
	'docker',
	'compose',
	'-f',
	'compose.yaml',
	'-f',
	'orthanc/e2e/compose.import.yaml',
	...args,
];

async function waitFor(
	what: string,
	check: () => Promise<boolean>,
	tries = 60,
	everyMs = 3000,
) {
	for (let i = 0; i < tries; i++) {
		if (await check()) return;
		await Bun.sleep(everyMs);
	}
	throw new Error(`timed out waiting for ${what}`);
}

const redis = new RedisClient(redisUrl);
const objects = createObjects({
	bucket: 'dicom',
	endpoint: minioUrl,
	region: 'us-east-1',
	accessKeyId: minioUser,
	secretAccessKey: minioPassword,
});
const orthanc = createOrthancClient({
	url: orthancUrl,
	user: restUser,
	password: restPassword,
	timeoutMs: 30_000,
});

let issuer: TestIssuer;
let tmpDir: string;
let app: ReturnType<typeof createApp>;
const jobs = new Map<string, StudyReceivedEvent>();

const orthancGet = (path: string) =>
	fetch(`${orthancUrl}${path}`, {
		headers: {
			authorization: `Basic ${Buffer.from(`${restUser}:${restPassword}`).toString('base64')}`,
		},
	});

const quarantineKeys = async () =>
	(await objects.list({ prefix: 'quarantine/', limit: 1000 })).items.map(
		(item) => item.key,
	);

beforeAll(async () => {
	issuer = await startTestIssuer();
	tmpDir = await mkdtemp(join(tmpdir(), 'dicom-imp-e2e-'));
	await run(compose('up', '-d', '--build', 'orthanc', 'redis'));
	await waitFor('orthanc to be healthy', async () => {
		const out = await run(
			[
				'docker',
				'inspect',
				'-f',
				'{{.State.Health.Status}}',
				`${project}-orthanc-1`,
			],
			{ allowFail: true },
		);
		return out.stdout.trim() === 'healthy';
	});
	const eventsState = memoryEventsState();
	const imports = createImportService({
		store: redisImportStore(redis),
		locker: redisImportLocker(redis),
		studyLocker: redisStudyLocker(redis),
		quarantine: s3Quarantine(objects),
		orthanc,
		events: createStudyEvents({
			queue: {
				async add(data, { id }) {
					if (!jobs.has(id)) jobs.set(id, data);
				},
			},
			state: eventsState,
		}),
		marks: eventsState,
		settings: {
			tmpDir,
			maxBytes: 64 * 1024 * 1024,
			maxFiles: 1000,
			maxInstanceBytes: 16 * 1024 * 1024,
			ticketTtlSeconds: 600,
			retentionSeconds: 86_400,
			uidRoot: '2.25',
		},
		now: Date.now,
		live: new Map(),
	});
	app = createApp({
		verifier: issuer.verifier,
		metrics: createMetrics(),
		tickets: createTicketService({ store: memoryStore() }),
		checks: {},
		healthTimeoutMs: 1000,
		worklist: createWorklistStore({
			directory: '/nonexistent',
			uidRoot: '2.25',
		}),
		imports,
	});
}, 600_000);

afterAll(async () => {
	redis.close();
	issuer?.stop();
	if (tmpDir) await rm(tmpDir, { recursive: true, force: true });
	// Never `-v`: volumes are kept.
	await run(compose('down'), { allowFail: true });
}, 120_000);

const json = { 'content-type': 'application/json' };
const bearer = async () => ({
	authorization: `Bearer ${await issuer.token({ scope: SCOPES.import })}`,
});

const syntheticZip = () =>
	zip([
		{
			name: 'DICOM/IM0001',
			data: dicomFile({
				studyUid: S1,
				sopUid: `${S1}.1.1`,
				patientId: 'CD-ORIG',
			}),
		},
		{
			name: 'DICOM/IM0002',
			data: dicomFile({
				studyUid: S1,
				sopUid: `${S1}.1.2`,
				patientId: 'CD-ORIG',
			}),
		},
		{
			name: 'DICOM/IM0003',
			data: dicomFile({
				studyUid: S2,
				sopUid: `${S2}.1.1`,
				patientId: 'CD-ORIG',
				modality: 'MR',
			}),
		},
		{ name: 'AUTORUN.INF', data: new TextEncoder().encode('[autorun]') },
	]);

async function createImport() {
	const response = await app.request('/v1/imports', {
		method: 'POST',
		headers: { ...json, ...(await bearer()) },
		body: JSON.stringify({ organizationId: 'org-e2e', subject: 'user-e2e' }),
	});
	expect(response.status).toBe(201);
	return (await response.json()) as { importId: string; uploadTicket: string };
}

const put = (
	created: { importId: string; uploadTicket: string },
	body: Uint8Array,
) =>
	app.request(`/v1/imports/${created.importId}/content`, {
		method: 'PUT',
		headers: { authorization: `ImportTicket ${created.uploadTicket}` },
		body: body as BodyInit,
	});

describe('CD / zip import against Orthanc, MinIO and Redis', () => {
	test('uploads, lists, commits with a rewritten patient and leaves nothing', async () => {
		const created = await createImport();
		const uploaded = await put(created, syntheticZip());
		expect(uploaded.status).toBe(200);
		expect((await quarantineKeys()).length).toBeGreaterThan(0);

		const status = await app.request(`/v1/imports/${created.importId}`, {
			headers: await bearer(),
		});
		const body = (await status.json()) as {
			status: string;
			studies: { studyInstanceUid: string; instanceCount: number }[];
			skipped: { notDicom: number };
		};
		expect(body.status).toBe('parsed');
		expect(body.studies.map((one) => one.studyInstanceUid).sort()).toEqual([
			S1,
			S2,
		]);
		expect(body.skipped.notDicom).toBe(1);

		const done = await app.request(`/v1/imports/${created.importId}/commit`, {
			method: 'POST',
			headers: { ...json, ...(await bearer()) },
			body: JSON.stringify({
				studyInstanceUids: [S1],
				patient: { id: 'APP-PATIENT-7', issuer: 'consuming-app' },
			}),
		});
		expect(done.status).toBe(200);

		const found = await orthancGet('/studies');
		const ids = (await found.json()) as string[];
		expect(ids).toHaveLength(1);
		const study = (await (await orthancGet(`/studies/${ids[0]}`)).json()) as {
			// biome-ignore lint/style/useNamingConvention: Orthanc's JSON
			PatientMainDicomTags: { PatientID: string };
			// biome-ignore lint/style/useNamingConvention: Orthanc's JSON
			MainDicomTags: { StudyInstanceUID: string };
		};
		expect(study.MainDicomTags.StudyInstanceUID).toBe(S1);
		expect(study.PatientMainDicomTags.PatientID).toBe('APP-PATIENT-7');

		const event = [...jobs.values()].find((one) => one.studyInstanceUid === S1);
		expect(event?.source).toBe('import');
		expect(event?.instanceCount).toBe(2);
		expect(
			(await quarantineKeys()).filter((key) => key.includes(created.importId)),
		).toEqual([]);
		expect(await readdir(tmpDir)).toEqual([]);
	});

	test('an abort removes quarantine and the record', async () => {
		const created = await createImport();
		expect((await put(created, syntheticZip())).status).toBe(200);
		const deleted = await app.request(`/v1/imports/${created.importId}`, {
			method: 'DELETE',
			headers: await bearer(),
		});
		expect(deleted.status).toBe(204);
		expect(
			(await quarantineKeys()).filter((key) => key.includes(created.importId)),
		).toEqual([]);
		const gone = await app.request(`/v1/imports/${created.importId}`, {
			headers: await bearer(),
		});
		expect(gone.status).toBe(404);
		expect(await readdir(tmpDir)).toEqual([]);
	});
});
