/**
 * Compose e2e for the "images received" events (slice 7). Heavy: it builds the
 * Orthanc image and boots Orthanc, MinIO and Redis. Run it on a quiet machine
 * with `bun run test:orthanc`; the root `test` script leaves it out.
 *
 * dicom-server's events follower runs in this process against the stack's
 * Orthanc (REST on a loopback port, only for this spec) and its Redis. A test
 * modality (DCMTK `storescu`) sends a synthetic study by C-STORE and the spec
 * reads `dicom-study-received` through a real `@softistx/redis` queue worker.
 * "Restarting dicom-server" is stopping the follower and starting another one on
 * the same Redis, with instances stored while none was running.
 *
 * Own compose project (`dicom-e2e-ev`), own ports and random credentials. The
 * project's volumes are dropped at the start of a run (a clean study count) and
 * kept when it ends.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { RedisClient } from 'bun';
import { createFollower } from '../../apps/dicom-server/src/events/follower';
import { createOrganizationResolver } from '../../apps/dicom-server/src/events/organization';
import {
	bindStudyReceivedConsumer,
	bindStudyReceivedQueue,
} from '../../apps/dicom-server/src/events/queue';
import { redisEventsState } from '../../apps/dicom-server/src/events/state';
import { createStudyEvents } from '../../apps/dicom-server/src/events/study-events';
import { createOrthancClient } from '../../apps/dicom-server/src/orthanc';
import type { StudyReceivedEvent } from '../../packages/dicom/src/events';

const root = resolve(import.meta.dir, '../..');
const project = 'dicom-e2e-ev';
const restUser = 'dicom-server';
const restPassword = randomBytes(18).toString('hex');
const minioPassword = randomBytes(18).toString('hex');
const restPort = 18042;
const redisPort = 16379;
const studyUid = '1.2.826.0.1.3680043.10.1139.1';
let emptyWorklistDir = '';

const env: Record<string, string | undefined> = {
	...process.env,
	...Object.fromEntries([
		['COMPOSE_PROJECT_NAME', project],
		['DICOM_PORT', '14442'],
		['MINIO_API_PORT', '19200'],
		['MINIO_CONSOLE_PORT', '19201'],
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
	'orthanc/e2e/compose.events.yaml',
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

/** Sends the synthetic study's instance `n` (same study and series, own SOP instance UID). */
async function sendInstance(n: number) {
	const dump = (
		await Bun.file(resolve(import.meta.dir, 'synthetic.dump')).text()
	)
		.replace(
			'[1.2.826.0.1.3680043.10.1139.1.1.1]',
			`[1.2.826.0.1.3680043.10.1139.1.1.${n}]`,
		)
		.replace('(0020,0013) IS [1]', `(0020,0013) IS [${n}]`);
	await inModality(
		`cat > /tmp/i${n}.dump <<'EOF'\n${dump}\nEOF\ndump2dcm +te /tmp/i${n}.dump /tmp/i${n}.dcm`,
	);
	await inModality(
		`storescu -aet TESTMOD -aec DICOMHUB orthanc 4242 /tmp/i${n}.dcm 2>&1`,
	);
}

let redis: RedisClient;
let consumer: RedisClient;
const received: StudyReceivedEvent[] = [];

function startFollower(aeOrganizations: Record<string, string>) {
	const state = redisEventsState(redis);
	return createFollower({
		orthanc: createOrthancClient({
			url: `http://127.0.0.1:${restPort}`,
			user: restUser,
			password: restPassword,
			timeoutMs: 5000,
		}),
		state,
		events: createStudyEvents({ queue: bindStudyReceivedQueue(redis), state }),
		organizations: createOrganizationResolver({
			worklistDirectory: emptyWorklistDir,
			aeOrganizations,
		}),
		pollMs: 500,
	});
}

beforeAll(async () => {
	emptyWorklistDir = await mkdtemp(join(tmpdir(), 'dicom-e2e-ev-'));
	// A clean start: the previous run's study would otherwise count in this one.
	// Only this spec's own project volumes are dropped (`dicom-e2e-ev`).
	await run(compose('down', '-v'), { allowFail: true });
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

describe('study events through Orthanc and Redis', () => {
	test('a stored study is received once, with no organisation for an unknown AE title', async () => {
		const follower = startFollower({});
		follower.start();
		try {
			await sendInstance(1);
			await waitFor('the first event', () => received.length >= 1, 60);
			const [event] = received;
			expect(event?.studyInstanceUid).toBe(studyUid);
			expect(event?.organizationId).toBeNull();
			expect(event?.update).toBe(false);
			expect(event?.source).toBe('modality');
			expect(event?.accessionNumber).toBe('ACC-E2E-0001');
			expect(event?.instanceCount).toBe(1);
			expect(event?.modalities).toEqual(['CT']);
			expect(event?.dicomPatient.id).toBe('E2E-0001');
			// The same instance sent again adds nothing: no second event.
			await sendInstance(1);
			await Bun.sleep(6000);
			expect(received.length).toBe(1);
		} finally {
			await follower.stop();
		}
	}, 180_000);

	test('a restart loses nothing: instances stored meanwhile give one update event', async () => {
		// dicom-server is down while a second instance arrives and the study turns stable again.
		await sendInstance(2);
		await Bun.sleep(5000);
		expect(received.length).toBe(1);

		const restarted = startFollower(
			Object.fromEntries([['TESTMOD', 'org-ae']]),
		);
		restarted.start();
		try {
			await waitFor('the update event', () => received.length >= 2, 60);
			await Bun.sleep(4000);
			expect(received.length).toBe(2);
			const update = received[1];
			expect(update?.update).toBe(true);
			expect(update?.instanceCount).toBe(2);
			expect(update?.organizationId).toBe('org-ae');
			expect(update?.eventId).not.toBe(received[0]?.eventId);
		} finally {
			await restarted.stop();
		}
	}, 180_000);
});
