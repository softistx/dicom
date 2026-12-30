/**
 * Compose e2e for the hardened Orthanc (slice 1). Heavy: it builds the image,
 * boots Orthanc and MinIO, and takes a few minutes. Run it on a quiet machine
 * with `bun run test:orthanc`; the root `test` script leaves it out.
 *
 * It sends a synthetic study (no patient data) by C-STORE from an allowed AE
 * title and from another one, then reads it back over DICOMweb with the REST
 * account, and checks that nothing else gets in.
 *
 * Needs Docker. Uses its own compose project (`dicom-e2e`), its own ports and
 * random credentials. The project is stopped at the end, its volumes kept.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

const root = resolve(import.meta.dir, '../..');
const project = 'dicom-e2e';
const dicomPort = 14242;
const minioApiPort = 19000;
const minioConsolePort = 19001;
const restUser = 'dicom-server';
const restPassword = randomBytes(18).toString('hex');
const minioUser = 'e2e-minio';
const minioPassword = randomBytes(18).toString('hex');
const studyUid = '1.2.826.0.1.3680043.10.1139.1';

const env = {
	...process.env,
	...Object.fromEntries([
		['COMPOSE_PROJECT_NAME', project],
		['DICOM_PORT', String(dicomPort)],
		['MINIO_API_PORT', String(minioApiPort)],
		['MINIO_CONSOLE_PORT', String(minioConsolePort)],
		['MINIO_ROOT_USER', minioUser],
		['MINIO_ROOT_PASSWORD', minioPassword],
		['ORTHANC_REST_USER', restUser],
		['ORTHANC_REST_PASSWORD', restPassword],
		['ORTHANC_AET', 'DICOMHUB'],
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
	...args,
];

const inModality = (script: string, opts?: { allowFail?: boolean }) =>
	run(compose('exec', '-T', 'modality', 'bash', '-c', script), opts);

const restAuth = `-u '${restUser}:${restPassword}'`;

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

beforeAll(async () => {
	// Only what this spec exercises (the stack's other services are not started).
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
}, 120_000);

describe('hardened Orthanc', () => {
	test('refuses to start with a weak REST password', async () => {
		const out = await run(
			[
				'docker',
				'run',
				'--rm',
				'-e',
				`ORTHANC_REST_USER=${restUser}`,
				'-e',
				'ORTHANC_REST_PASSWORD=orthanc',
				'-e',
				'ORTHANC_AET=DICOMHUB',
				'-e',
				'ACCEPTED_AE_TITLES={}',
				'-e',
				'S3_ENDPOINT=http://minio:9000',
				'-e',
				'S3_REGION=us-east-1',
				'-e',
				'S3_BUCKET=dicom',
				'-e',
				'S3_ACCESS_KEY=x',
				'-e',
				'S3_SECRET_KEY=xxxxxxxx',
				`${project}-orthanc`,
			],
			{ allowFail: true },
		);
		expect(out.code).not.toBe(0);
		expect(out.stderr).toContain('ORTHANC_REST_PASSWORD must be');
	}, 120_000);

	test('stores a C-STORE from an allowed AE title and refuses another', async () => {
		const dump = await Bun.file(
			resolve(import.meta.dir, 'synthetic.dump'),
		).text();
		await inModality(
			`cat > /tmp/synthetic.dump <<'EOF'\n${dump}\nEOF\ndump2dcm +te /tmp/synthetic.dump /tmp/synthetic.dcm`,
		);

		const allowed = await inModality(
			'storescu -aet TESTMOD -aec DICOMHUB orthanc 4242 /tmp/synthetic.dcm 2>&1',
		);
		expect(allowed.code).toBe(0);

		const refused = await inModality(
			'storescu -aet INTRUDER -aec DICOMHUB orthanc 4242 /tmp/synthetic.dcm 2>&1',
			{
				allowFail: true,
			},
		);
		expect(refused.code).not.toBe(0);

		const wrongCalled = await inModality(
			'storescu -aet TESTMOD -aec NOTME orthanc 4242 /tmp/synthetic.dcm 2>&1',
			{
				allowFail: true,
			},
		);
		expect(wrongCalled.code).not.toBe(0);
	}, 120_000);

	test('reads the study back over DICOMweb with the REST account only', async () => {
		let studies = '';
		await waitFor(
			'the study in QIDO-RS',
			async () => {
				const out = await inModality(
					`curl -s ${restAuth} -H 'Accept: application/dicom+json' http://orthanc:8042/dicom-web/studies`,
					{ allowFail: true },
				);
				studies = out.stdout;
				return studies.includes(studyUid);
			},
			20,
			1000,
		);
		expect(studies).toContain(studyUid);

		const wado = await inModality(
			`curl -s -o /dev/null -w '%{http_code}' ${restAuth} -H 'Accept: multipart/related; type="application/dicom"' http://orthanc:8042/dicom-web/studies/${studyUid}`,
		);
		expect(wado.stdout.trim()).toBe('200');

		const noCreds = await inModality(
			`curl -s -o /dev/null -w '%{http_code}' http://orthanc:8042/dicom-web/studies`,
		);
		expect(noCreds.stdout.trim()).toBe('401');

		const wrongCreds = await inModality(
			`curl -s -o /dev/null -w '%{http_code}' -u '${restUser}:wrong' http://orthanc:8042/dicom-web/studies`,
		);
		expect(wrongCreds.stdout.trim()).toBe('401');

		const defaultCreds = await inModality(
			`curl -s -o /dev/null -w '%{http_code}' -u 'orthanc:orthanc' http://orthanc:8042/dicom-web/studies`,
		);
		expect(defaultCreds.stdout.trim()).toBe('401');
	}, 120_000);

	test('keeps the image in the object store, not on the volume', async () => {
		const listing = await inModality(
			`curl -s --user '${minioUser}:${minioPassword}' --aws-sigv4 'aws:amz:us-east-1:s3' 'http://minio:9000/dicom?list-type=2'`,
		);
		expect(listing.stdout).toContain('<Key>');
	}, 60_000);

	test('leaves the Explorer UI off and the REST port unpublished', async () => {
		const ui = await inModality(
			`curl -s -o /dev/null -w '%{http_code}' ${restAuth} http://orthanc:8042/ui/app/index.html`,
		);
		expect(ui.stdout.trim()).toBe('404');

		await expect(fetch('http://127.0.0.1:8042/system')).rejects.toThrow();
		const ports = await run(compose('port', 'orthanc', '8042'), {
			allowFail: true,
		});
		expect(ports.stdout.trim()).toBe('');
		const dicom = await run(compose('port', 'orthanc', '4242'));
		expect(dicom.stdout.trim()).toBe(`127.0.0.1:${dicomPort}`);
	}, 60_000);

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

	test('answers the healthcheck', async () => {
		const out = await run(
			compose(
				'exec',
				'-T',
				'orthanc',
				'python3',
				'/usr/local/bin/healthcheck.py',
			),
		);
		expect(out.code).toBe(0);
	}, 60_000);
});
