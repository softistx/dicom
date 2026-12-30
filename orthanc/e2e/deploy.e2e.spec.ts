/**
 * Compose e2e for the deploy kit (slice 11). Heavy: it builds both images and
 * boots the whole fragment (Orthanc, dicom-server, Redis, MinIO). Run it on a
 * quiet machine with `bun run test:deploy`; the root `test` script leaves it out.
 *
 * A fresh stack from `deploy/compose.yaml` (images built locally through
 * `deploy/compose.local.yaml`, secret files made by `deploy/make-secrets.sh`
 * into a throwaway folder) must pass `/health`, receive a synthetic study by
 * C-STORE, and keep what the kit promises: nothing published but the DICOM
 * port, no secret in the environment, a limit on every service. It prints a
 * `docker stats` sample so the numbers can go in the pull request.
 *
 * Own compose project (`dicom-deploy-e2e`), own port, random credentials. The
 * project is stopped at the end, its volumes kept.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
	chmodSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dir, '../..');
const project = 'dicom-deploy-e2e';
const dicomPort = '14444';
const studyUid = '1.2.826.0.1.3680043.10.1139.1';
const secretsDir = mkdtempSync(join(tmpdir(), 'dicom-secrets-'));

const env = {
	...process.env,
	...Object.fromEntries([
		['COMPOSE_PROJECT_NAME', project],
		['DICOM_ORTHANC_IMAGE', `${project}-orthanc:local`],
		['DICOM_SERVER_IMAGE', `${project}-server:local`],
		['DICOM_SECRETS_DIR', secretsDir],
		['DICOM_BIND', '127.0.0.1'],
		['DICOM_PORT', dicomPort],
		['DICOM_APP_NETWORK', `${project}-app`],
		['ORTHANC_AET', 'DICOMHUB'],
		[
			'ACCEPTED_AE_TITLES',
			JSON.stringify({ testmod: ['TESTMOD', '10.211.79.10', 104] }),
		],
		['AE_ORGANIZATIONS', '{"TESTMOD":"org-test"}'],
		['STUDY_QUIET_SECONDS', '5'],
		['CLAVIX_ISSUER', 'https://clavix.invalid'],
		['CLAVIX_AUDIENCE', 'https://dicom.invalid'],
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
	'deploy/compose.yaml',
	'-f',
	'deploy/compose.local.yaml',
	'-f',
	'orthanc/e2e/compose.deploy.yaml',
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

const health = async (service: string) =>
	(
		await run(
			[
				'docker',
				'inspect',
				'-f',
				'{{.State.Health.Status}}',
				`${project}-${service}-1`,
			],
			{ allowFail: true },
		)
	).stdout.trim();

beforeAll(async () => {
	await run(['bash', 'deploy/make-secrets.sh', secretsDir]);
	// The throwaway files belong to the test user: let the containers' uids read them.
	for (const name of readdirSync(secretsDir))
		chmodSync(join(secretsDir, name), 0o644);
	// A clean start: Redis remembers the studies it already announced, so a volume left by
	// a previous run would give no new event. Only this spec's own project (`dicom-deploy-e2e`).
	await run(compose('down', '-v'), { allowFail: true });
	await run(compose('up', '-d', '--build'));
	await waitFor('the stack to be healthy', async () => {
		const states = await Promise.all(
			['orthanc', 'dicom-server', 'redis', 'minio'].map(health),
		);
		return states.every((state) => state === 'healthy');
	});
}, 900_000);

afterAll(async () => {
	// Volumes are kept for a look after a failure; the next run drops them.
	await run(compose('down'), { allowFail: true });
	rmSync(secretsDir, { recursive: true, force: true });
}, 120_000);

describe('deploy kit', () => {
	test('dicom-server answers /health with every dependency up', async () => {
		const out = await inModality(
			"curl -s -w '\\n%{http_code}' http://dicom-server:3000/health",
		);
		const [body, status] = [
			out.stdout.trim().split('\n').slice(0, -1).join('\n'),
			out.stdout.trim().split('\n').pop(),
		];
		expect(status).toBe('200');
		expect(body).not.toContain('"down"');
	});

	test('receives a synthetic study from the allowed AE title', async () => {
		const dump = readFileSync(
			resolve(import.meta.dir, 'synthetic.dump'),
			'utf8',
		);
		await inModality(
			`cat > /tmp/synthetic.dump <<'EOF'\n${dump}\nEOF\ndump2dcm +te /tmp/synthetic.dump /tmp/synthetic.dcm`,
		);
		const stored = await inModality(
			'storescu -aet TESTMOD -aec DICOMHUB orthanc 4242 /tmp/synthetic.dcm 2>&1',
		);
		expect(stored.code).toBe(0);
		const password = readFileSync(
			join(secretsDir, 'orthanc_rest_password'),
			'utf8',
		);
		await waitFor(
			'the study in QIDO-RS',
			async () => {
				const out = await inModality(
					`curl -s -u 'dicom-server:${password}' -H 'Accept: application/dicom+json' http://orthanc:8042/dicom-web/studies`,
					{ allowFail: true },
				);
				return out.stdout.includes(studyUid);
			},
			20,
			1000,
		);
	}, 120_000);

	test('transcodes the study to HTJ2K through the /htj2k tmpfs', async () => {
		// The study is stable after STUDY_QUIET_SECONDS; the event queues the job,
		// whose encoder subprocess writes the raw frame under /htj2k (read-only root).
		const metric = async (line: RegExp) => {
			const out = await inModality('curl -s http://dicom-server:3000/metrics', {
				allowFail: true,
			});
			return Number(line.exec(out.stdout)?.[1] ?? 0);
		};
		await waitFor(
			'an HTJ2K frame to be encoded',
			async () =>
				(await metric(/dicom_htj2k_frames_total\{result="encoded"\} (\d+)/)) >=
				1,
			40,
			2000,
		);
		expect(
			await metric(/dicom_htj2k_jobs_total\{outcome="done"\} (\d+)/),
		).toBeGreaterThanOrEqual(1);
		expect(
			await metric(/dicom_htj2k_frames_total\{result="failed"\} (\d+)/),
		).toBe(0);
		// Nothing is left behind in the scratch folder.
		const left = await run(
			compose('exec', '-T', 'dicom-server', 'sh', '-c', 'ls -A /htj2k | wc -l'),
		);
		expect(left.stdout.trim()).toBe('0');
	}, 120_000);

	test('keeps /tmp small and gives imports their own writable volume', async () => {
		const mounts = await run(
			compose('exec', '-T', 'dicom-server', 'cat', '/proc/mounts'),
		);
		expect(mounts.stdout).toMatch(/ \/tmp tmpfs .*size=16384k/);
		const write = await run(
			compose(
				'exec',
				'-T',
				'dicom-server',
				'sh',
				'-c',
				'touch /import/.probe && rm /import/.probe',
			),
		);
		expect(write.code).toBe(0);
	});

	test('runs Orthanc as uid 1000 with no capability', async () => {
		const out = await run(
			compose(
				'exec',
				'-T',
				'orthanc',
				'grep',
				'-E',
				'^(Uid|CapEff):',
				'/proc/1/status',
			),
		);
		expect(out.stdout).toMatch(/Uid:\t1000\t1000/);
		expect(out.stdout).toMatch(/CapEff:\t0{16}/);
	}, 60_000);

	test("gives the services a bucket account, not MinIO's root", async () => {
		const read = (name: string) => readFileSync(join(secretsDir, name), 'utf8');
		expect(read('s3_access_key')).not.toBe(read('minio_root_user'));
		// `local` is root's alias; `app` is made from the services' keys, on stdin.
		const script = [
			'mc --config-dir /mc/app alias set app http://minio:9000 >/dev/null',
			'mc --config-dir /mc/app ls app/dicom >/dev/null || exit 3',
			'mc --config-dir /mc/app admin user list app >/dev/null 2>&1 && exit 4',
			'mc mb --ignore-existing local/other >/dev/null',
			'mc --config-dir /mc/app ls app/other >/dev/null 2>&1 && exit 5',
			'exit 0',
		].join('\n');
		const proc = Bun.spawn(
			compose(
				'run',
				'--rm',
				'-T',
				'--entrypoint',
				'bash',
				'minio-init',
				'-c',
				script,
			),
			{
				cwd: root,
				env,
				stdin: new TextEncoder().encode(
					`${read('s3_access_key')}\n${read('s3_secret_key')}\n`,
				),
				stdout: 'pipe',
				stderr: 'pipe',
			},
		);
		expect(await proc.exited).toBe(0);
	}, 60_000);

	test('publishes the DICOM port on the bound address only', async () => {
		const ports = (
			await run([
				'docker',
				'ps',
				'--filter',
				`label=com.docker.compose.project=${project}`,
				'--format',
				'{{.Names}} {{.Ports}}',
			])
		).stdout;
		const published = ports.split('\n').filter((line) => line.includes('->'));
		expect(published).toHaveLength(1);
		expect(published[0]).toContain(`127.0.0.1:${dicomPort}->4242/tcp`);
		expect(ports).not.toContain('8042->');
		expect(ports).not.toContain('9001->');
	});

	test('keeps secrets out of every container environment', async () => {
		const secrets = readdirSync(secretsDir)
			.filter((name) => name !== 'mc_config.json')
			.map((name) => readFileSync(join(secretsDir, name), 'utf8'));
		for (const service of [
			'orthanc',
			'dicom-server',
			'minio',
			'minio-init',
			'redis',
		]) {
			const inspect = (
				await run(
					[
						'docker',
						'inspect',
						'-f',
						'{{json .Config.Env}}',
						`${project}-${service}-1`,
					],
					{ allowFail: true },
				)
			).stdout;
			for (const secret of secrets) expect(inspect).not.toContain(secret);
		}
	});

	test('gives every running service a CPU and memory limit', async () => {
		const out = await run([
			'docker',
			'inspect',
			'-f',
			'{{.Name}} {{.HostConfig.NanoCpus}} {{.HostConfig.Memory}}',
			...['orthanc', 'dicom-server', 'redis', 'minio'].map(
				(s) => `${project}-${s}-1`,
			),
		]);
		for (const line of out.stdout.trim().split('\n')) {
			const [, cpus, memory] = line.split(' ');
			expect(Number(cpus)).toBeGreaterThan(0);
			expect(Number(memory)).toBeGreaterThan(0);
		}
	});

	test('stays within its limits (docker stats sample)', async () => {
		await Bun.sleep(5000);
		const out = await run([
			'docker',
			'stats',
			'--no-stream',
			'--format',
			'{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.MemPerc}}',
			...['orthanc', 'dicom-server', 'redis', 'minio'].map(
				(s) => `${project}-${s}-1`,
			),
		]);
		console.log(`docker stats sample:\n${out.stdout}`);
		for (const line of out.stdout.trim().split('\n')) {
			const percent = Number.parseFloat(line.split('\t')[3] ?? '100');
			expect(percent).toBeLessThan(90);
		}
	}, 60_000);
});
