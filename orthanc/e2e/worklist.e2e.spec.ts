/**
 * Compose e2e for the worklist (slice 6). Heavy: it builds the Orthanc image
 * and boots Orthanc and MinIO. Run it on a quiet machine with
 * `bun run test:orthanc`; the root `test` script leaves it out.
 *
 * The real dicom-server app (routes, scope guard, store) runs in this process
 * on a fake Clavix issuer and writes into a host folder that Orthanc mounts as
 * its worklist database. A test modality (DCMTK `findscu`) then queries Orthanc
 * with a DICOM worklist C-FIND, as a CT or an ultrasound would.
 *
 * Own compose project (`dicom-e2e-wl`), own ports and random credentials. The
 * project is stopped at the end, its volumes kept.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp } from '../../apps/dicom-server/src/app';
import { createMetrics } from '../../apps/dicom-server/src/metrics';
import {
	startTestIssuer,
	type TestIssuer,
} from '../../apps/dicom-server/src/test-issuer';
import { memoryStore } from '../../apps/dicom-server/src/tickets/testing';
import { createTicketService } from '../../apps/dicom-server/src/tickets/tickets';
import { createWorklistStore } from '../../apps/dicom-server/src/worklist';
import {
	cancelWorklistItem,
	publishWorklistItem,
	type WorklistItem,
} from '../../packages/dicom/src';

const root = resolve(import.meta.dir, '../..');
const project = 'dicom-e2e-wl';
const restUser = 'dicom-server';
const restPassword = randomBytes(18).toString('hex');
const minioPassword = randomBytes(18).toString('hex');
let worklistDir = '';
let issuer: TestIssuer;
let env: Record<string, string | undefined> = {};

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
	if (code !== 0 && !opts.allowFail) {
		throw new Error(`${cmd.join(' ')} exited ${code}\n${stdout}\n${stderr}`);
	}
	return { code, stdout, stderr };
}

const compose = (...args: string[]) => [
	'docker',
	'compose',
	'-f',
	'compose.yaml',
	'-f',
	'orthanc/e2e/compose.e2e.yaml',
	'-f',
	'orthanc/e2e/compose.worklist.yaml',
	...args,
];

const inModality = (script: string, opts?: { allowFail?: boolean }) =>
	run(compose('exec', '-T', 'modality', 'bash', '-c', script), opts);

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

/** A worklist C-FIND by accession number, from the modality; returns its raw answer. */
async function findWorklist(accessionNumber: string, aet = 'TESTMOD') {
	const out = await inModality(
		`findscu -W -v -aet ${aet} -aec DICOMHUB -k "(0008,0050)=${accessionNumber}" -k "(0010,0010)" -k "(0020,000D)" -k "(0040,0100)[0].(0008,0060)" -k "(0040,0100)[0].(0040,0002)" orthanc 4242 2>&1`,
		{ allowFail: true },
	);
	return {
		text: out.stdout + out.stderr,
		code: out.code,
		matches:
			(out.stdout + out.stderr).match(/Find Response: \d+ \(Pending\)/g)
				?.length ?? 0,
	};
}

const item: WorklistItem = {
	organizationId: 'org-1',
	accessionNumber: 'ACC-E2E-1',
	patient: {
		id: 'P-E2E-1',
		issuer: 'e2e-hospital',
		familyName: 'Doe',
		givenName: 'Jane',
		birthDate: '1980-02-03',
		sex: 'F',
	},
	procedure: { code: 'CT-CHEST', description: 'CT chest' },
	modality: 'CT',
	stationAeTitle: 'TESTMOD',
	scheduledStart: '2026-12-15T09:30',
	priority: 'routine',
	requestingPhysician: 'Roe^Richard',
};

beforeAll(async () => {
	worklistDir = await mkdtemp(join(tmpdir(), 'dicom-e2e-wl-'));
	issuer = await startTestIssuer();
	env = {
		...process.env,
		...Object.fromEntries([
			['COMPOSE_PROJECT_NAME', project],
			['DICOM_PORT', '14342'],
			['MINIO_API_PORT', '19100'],
			['MINIO_CONSOLE_PORT', '19101'],
			['MINIO_ROOT_USER', 'e2e-minio'],
			['MINIO_ROOT_PASSWORD', minioPassword],
			['ORTHANC_REST_USER', restUser],
			['ORTHANC_REST_PASSWORD', restPassword],
			['ORTHANC_AET', 'DICOMHUB'],
			['WORKLIST_E2E_DIR', worklistDir],
			[
				'ACCEPTED_AE_TITLES',
				JSON.stringify({ testmod: ['TESTMOD', '10.211.77.10', 104] }),
			],
		]),
	};
	await run(compose('up', '-d', '--build', 'orthanc', 'modality'));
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
}, 600_000);

afterAll(async () => {
	// Never `-v`: volumes are kept.
	await run(compose('down'), { allowFail: true });
	issuer?.stop();
	if (worklistDir) await rm(worklistDir, { recursive: true, force: true });
}, 120_000);

describe('worklist through dicom-server and Orthanc', () => {
	function server(scope = 'dicom:worklist') {
		const app = createApp({
			tickets: createTicketService({ store: memoryStore() }),
			verifier: issuer.verifier,
			metrics: createMetrics(),
			checks: {},
			healthTimeoutMs: 200,
			worklist: createWorklistStore({
				directory: worklistDir,
				uidRoot: '2.25',
			}),
		});
		return issuer.token({ scope }).then((token) => ({
			baseUrl: 'http://dicom-server',
			token,
			fetch: ((url: string | URL | Request, init?: RequestInit) =>
				app.request(String(url), init)) as typeof fetch,
		}));
	}

	test('a published entry is returned by a modality C-FIND, once, even when published twice', async () => {
		const options = await server();
		const first = await publishWorklistItem(options, item);
		await publishWorklistItem(options, item);

		const found = await findWorklist('ACC-E2E-1');
		expect(found.text).toContain('Doe^Jane');
		expect(found.text).toContain(first.studyInstanceUid);
		expect(found.matches).toBe(1);
	}, 120_000);

	test('another accession number is not returned', async () => {
		expect((await findWorklist('ACC-E2E-OTHER')).matches).toBe(0);
	}, 60_000);

	test('a token without the worklist scope publishes nothing', async () => {
		const options = await server('dicom:tickets');
		await expect(
			publishWorklistItem(options, { ...item, accessionNumber: 'ACC-E2E-2' }),
		).rejects.toMatchObject({ status: 403 });
		expect((await findWorklist('ACC-E2E-2')).matches).toBe(0);
	}, 60_000);

	test('a cancelled entry disappears from the worklist', async () => {
		const options = await server();
		await cancelWorklistItem(options, 'ACC-E2E-1', { organizationId: 'org-1' });
		expect((await findWorklist('ACC-E2E-1')).matches).toBe(0);
	}, 60_000);
});
