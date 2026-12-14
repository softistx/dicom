/**
 * Compose e2e for the RDSR dose events (slice 10). Heavy: it builds the Orthanc
 * image and boots Orthanc, MinIO and Redis. Run it on a quiet machine with
 * `bun test ./orthanc/e2e/dose.e2e.spec.ts`; the root `test` script leaves it out.
 *
 * dicom-server's events follower, with dose extraction, runs in this process
 * against the stack's Orthanc (REST on a loopback port, only for this spec) and
 * its Redis. A test modality (DCMTK `storescu`) sends a synthetic CT study and
 * its synthetic Radiation Dose SR by C-STORE, then a second study with no SR;
 * the spec reads `dicom-dose-report` through a real `@softistx/redis` queue
 * worker. Own compose project (`dicom-e2e-dose`), own ports and random
 * credentials. The project is stopped at the end, its volumes kept.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { RedisClient } from 'bun';
import {
	bindDoseReportConsumer,
	bindDoseReportQueue,
} from '../../apps/dicom-server/src/events/dose-queue';
import {
	createDoseReports,
	redisDoseState,
} from '../../apps/dicom-server/src/events/dose-reports';
import { createFollower } from '../../apps/dicom-server/src/events/follower';
import { createOrganizationResolver } from '../../apps/dicom-server/src/events/organization';
import {
	bindStudyReceivedConsumer,
	bindStudyReceivedQueue,
} from '../../apps/dicom-server/src/events/queue';
import {
	ctReport,
	toDump,
} from '../../apps/dicom-server/src/events/rdsr-fixtures';
import { redisEventsState } from '../../apps/dicom-server/src/events/state';
import { createStudyEvents } from '../../apps/dicom-server/src/events/study-events';
import { createOrthancClient } from '../../apps/dicom-server/src/orthanc';
import type { DoseReportEvent } from '../../packages/dicom/src/dose';
import type { StudyReceivedEvent } from '../../packages/dicom/src/events';

const root = resolve(import.meta.dir, '../..');
const project = 'dicom-e2e-dose';
const restUser = 'dicom-server';
const restPassword = randomBytes(18).toString('hex');
const minioPassword = randomBytes(18).toString('hex');
const restPort = 18142;
const redisPort = 16479;
const studyUid = '1.2.826.0.1.3680043.10.1139.1';
let emptyWorklistDir = '';

const env: Record<string, string | undefined> = {
	...process.env,
	...Object.fromEntries([
		['COMPOSE_PROJECT_NAME', project],
		['DICOM_PORT', '14542'],
		['MINIO_API_PORT', '19300'],
		['MINIO_CONSOLE_PORT', '19301'],
		['MINIO_ROOT_USER', 'e2e-minio'],
		['MINIO_ROOT_PASSWORD', minioPassword],
		['ORTHANC_REST_USER', restUser],
		['ORTHANC_REST_PASSWORD', restPassword],
		['ORTHANC_AET', 'DICOMHUB'],
		['STUDY_QUIET_SECONDS', '2'],
		['ORTHANC_REST_E2E_PORT', String(restPort)],
		['REDIS_E2E_PORT', String(redisPort)],
		[
			'ACCEPTED_AE_TITLES',
			JSON.stringify({ testmod: ['TESTMOD', '10.211.77.10', 104] }),
		],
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
	'orthanc/e2e/compose.dose.yaml',
	...args,
];

const inModality = (script: string, opts?: { allowFail?: boolean }) =>
	run(compose('exec', '-T', 'modality', 'bash', '-c', script), opts);

async function waitFor(
	what: string,
	check: () => Promise<boolean> | boolean,
	tries = 60,
	everyMs = 1000,
) {
	for (let i = 0; i < tries; i++) {
		if (await check()) return;
		await Bun.sleep(everyMs);
	}
	throw new Error(`timed out waiting for ${what}`);
}

const send = async (name: string, dump: string) => {
	await inModality(
		`cat > /tmp/${name}.dump <<'EOF'\n${dump}\nEOF\ndump2dcm +te /tmp/${name}.dump /tmp/${name}.dcm && test -s /tmp/${name}.dcm`,
	);
	await inModality(
		`storescu -aet TESTMOD -aec DICOMHUB orthanc 4242 /tmp/${name}.dcm 2>&1`,
	);
};

/** The synthetic CT slice, moved into the study `uid` when one is given. */
async function sendCt(uid?: string) {
	let dump = await Bun.file(resolve(import.meta.dir, 'synthetic.dump')).text();
	if (uid) {
		dump = dump
			.replace('[1.2.826.0.1.3680043.10.1139.1.1.1]', `[${uid}.1.1]`)
			.replace('[1.2.826.0.1.3680043.10.1139.1.1]', `[${uid}.1]`)
			.replace('[1.2.826.0.1.3680043.10.1139.1]', `[${uid}]`);
	}
	await send(uid ? 'ct2' : 'ct1', dump);
}

let redis: RedisClient;
let consumer: RedisClient;
const doses: DoseReportEvent[] = [];
const received: StudyReceivedEvent[] = [];

beforeAll(async () => {
	emptyWorklistDir = await mkdtemp(join(tmpdir(), 'dicom-e2e-dose-'));
	await run(compose('up', '-d', '--build', 'orthanc', 'modality', 'redis'));
	await waitFor(
		'orthanc to be healthy',
		async () => {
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
		},
		100,
		3000,
	);
	redis = new RedisClient(`redis://127.0.0.1:${redisPort}`);
	consumer = new RedisClient(`redis://127.0.0.1:${redisPort}`);
	bindDoseReportConsumer(consumer).work(async ({ data }) => {
		doses.push(data as DoseReportEvent);
	});
	bindStudyReceivedConsumer(consumer).work(async ({ data }) => {
		received.push(data as StudyReceivedEvent);
	});
}, 600_000);

afterAll(async () => {
	redis?.close();
	consumer?.close();
	// Never `-v`: volumes are kept.
	await run(compose('down'), { allowFail: true });
	if (emptyWorklistDir)
		await rm(emptyWorklistDir, { recursive: true, force: true });
}, 120_000);

describe('RDSR dose events through Orthanc and Redis', () => {
	test('a study with an RDSR gives one dose event; a study without gives none', async () => {
		const state = redisEventsState(redis);
		const orthanc = createOrthancClient({
			url: `http://127.0.0.1:${restPort}`,
			user: restUser,
			password: restPassword,
			timeoutMs: 5000,
		});
		const follower = createFollower({
			orthanc,
			state,
			events: createStudyEvents({
				queue: bindStudyReceivedQueue(redis),
				state,
			}),
			doseReports: createDoseReports({
				orthanc,
				queue: bindDoseReportQueue(redis),
				state: redisDoseState(redis),
			}),
			organizations: createOrganizationResolver({
				worklistDirectory: emptyWorklistDir,
				aeOrganizations: Object.fromEntries([['TESTMOD', 'org-ae']]),
			}),
			pollMs: 500,
		});
		follower.start();
		try {
			await sendCt();
			await send(
				'sr1',
				toDump(ctReport(), { id: 'E2E-0001', accession: 'ACC-E2E-0001' }),
			);
			await waitFor('the dose event', () => doses.length >= 1, 90);
			const [dose] = doses;
			expect(dose?.studyInstanceUid).toBe(studyUid);
			expect(dose?.organizationId).toBe('org-ae');
			expect(dose?.accessionNumber).toBe('ACC-E2E-0001');
			expect(dose?.modality).toBe('CT');
			expect(dose?.ctdiVolMaxMGy).toBe(12.5);
			expect(dose?.dlpTotalMGyCm).toBe(750);
			expect(dose?.deviceSerial).toBe('SN-TEST-0042');
			expect(dose?.irradiationEvents.map((e) => e.dlpMGyCm)).toEqual([
				450, 300,
			]);

			// A second study with no SR: its images event arrives, no dose event does.
			const second = '1.2.826.0.1.3680043.10.1139.7';
			await sendCt(second);
			await waitFor(
				'the second study event',
				() => received.some((e) => e.studyInstanceUid === second),
				90,
			);
			await Bun.sleep(4000);
			expect(doses.length).toBe(1);
		} finally {
			await follower.stop();
		}
	}, 300_000);
});
