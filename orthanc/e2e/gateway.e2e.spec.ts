/**
 * Compose e2e for the DICOMweb gateway (slice 4). Heavy: it builds the Orthanc
 * image and boots Orthanc, MinIO and Redis. Run it on a quiet machine with
 * `bun run test:gateway`; the root `test` script leaves it out.
 *
 * Two synthetic studies (no patient data) are stored by C-STORE. The gateway
 * runs in this process, against the real Orthanc over its REST account and a
 * real Redis ticket store, and a viewer-shaped request sequence goes through it.
 *
 * Own compose project (`dicom-gw-e2e`), own ports, random credentials. The
 * project is stopped at the end, its volumes kept.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { chmod, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { RedisClient } from 'bun';
import { createApp } from '../../apps/dicom-server/src/app';
import type { AuditEntry } from '../../apps/dicom-server/src/dicomweb/audit';
import { createEncoder } from '../../apps/dicom-server/src/htj2k/encoder';
import { createHtj2kServer } from '../../apps/dicom-server/src/htj2k/serve';
import type { ObjectStore } from '../../apps/dicom-server/src/htj2k/store';
import { s3Objects } from '../../apps/dicom-server/src/htj2k/testing';
import { createTranscoder } from '../../apps/dicom-server/src/htj2k/transcode';
import { createMetrics } from '../../apps/dicom-server/src/metrics';
import { createOrthancClient } from '../../apps/dicom-server/src/orthanc';
import {
	createTicketService,
	redisTicketStore,
} from '../../apps/dicom-server/src/tickets/tickets';
import { createWorklistStore } from '../../apps/dicom-server/src/worklist';
import { createDicomRelay } from '../../packages/dicom/src/relay';

const root = resolve(import.meta.dir, '../..');
const project = 'dicom-gw-e2e';
const orthancUrl = 'http://127.0.0.1:18042';
const redisUrl = 'redis://127.0.0.1:16379';
const restUser = 'dicom-server';
const restPassword = randomBytes(18).toString('hex');
const minioPassword = randomBytes(18).toString('hex');
const S1 = '1.2.826.0.1.3680043.10.1139.1';
const S2 = '1.2.826.0.1.3680043.10.1139.2';
const SERIES1 = `${S1}.1`;
const INSTANCE1 = `${SERIES1}.1`;
const SERIES2 = `${S2}.1`;
const INSTANCE2 = `${SERIES2}.1`;

const env = {
	...process.env,
	...Object.fromEntries([
		['COMPOSE_PROJECT_NAME', project],
		['DICOM_PORT', '14343'],
		['MINIO_API_PORT', '19100'],
		['MINIO_CONSOLE_PORT', '19101'],
		['MINIO_ROOT_USER', 'e2e-minio'],
		['MINIO_ROOT_PASSWORD', minioPassword],
		['ORTHANC_REST_USER', restUser],
		['ORTHANC_REST_PASSWORD', restPassword],
		['ORTHANC_AET', 'DICOMHUB'],
		[
			'ACCEPTED_AE_TITLES',
			JSON.stringify({ testmod: ['TESTMOD', '10.211.78.10', 104] }),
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
	'orthanc/e2e/compose.gateway.yaml',
	...args,
];

const inModality = (script: string) =>
	run(compose('exec', '-T', 'modality', 'bash', '-c', script));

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

// Frames transcoded to HTJ2K land in the stack's own MinIO bucket, through @softistx/s3.
const bucketObjects = s3Objects({
	bucket: 'dicom',
	endpoint: 'http://127.0.0.1:19100',
	region: 'us-east-1',
	accessKeyId: 'e2e-minio',
	secretAccessKey: minioPassword,
});
// A fresh key namespace per run, so objects a previous run left in the stack's MinIO never leak in.
const runPrefix = `e2e-${Date.now()}/`;
const objects: ObjectStore = {
	put: (key, body, options) =>
		bucketObjects.put(runPrefix + key, body, options),
	bytes: (key) => bucketObjects.bytes(runPrefix + key),
	exists: (key) => bucketObjects.exists(runPrefix + key),
};
const metrics = createMetrics();
const orthanc = createOrthancClient({
	url: orthancUrl,
	user: restUser,
	password: restPassword,
	timeoutMs: 30_000,
});
const redis = new RedisClient(redisUrl);
const store = redisTicketStore(redis);
const tickets = createTicketService({ store });
const audit: AuditEntry[] = [];
const app = createApp({
	// The gateway sits outside the machine guard: nothing here reads a bearer.
	verifier: {
		bearer: () => async () => {
			throw new Error('the gateway never asks for a machine token');
		},
	},
	metrics,
	tickets,
	checks: {},
	healthTimeoutMs: 1000,
	// The worklist routes are not exercised here.
	worklist: createWorklistStore({ directory: '/nonexistent', uidRoot: '2.25' }),
	dicomweb: {
		orthanc,
		htj2k: createHtj2kServer({ store: objects, metrics }),
		audit: (entry) => audit.push(entry),
	},
});

// The BFF's relay, wired straight to the gateway above (no network hop).
const relay = createDicomRelay({
	baseUrl: 'http://gateway.test',
	mountPrefix: '/api/dicom',
	fetch: ((input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		return Promise.resolve(app.request(url.pathname + url.search, init));
	}) as typeof fetch,
});
const viaRelay = (pathOrUrl: string, ticket: string, accept?: string) =>
	relay(
		new Request(new URL(pathOrUrl, 'http://app.test'), {
			headers: { 'x-dicom-ticket': ticket, ...(accept ? { accept } : {}) },
		}),
	);

const get = (path: string, ticket?: string, headers: HeadersInit = {}) =>
	app.request(`/v1/dicomweb/${path}`, {
		headers: {
			...(ticket ? { authorization: `DicomTicket ${ticket}` } : {}),
			...headers,
		},
	});

const issue = (
	scope: 'view' | 'download',
	studyInstanceUids: string[],
	ttlSeconds = 300,
) =>
	tickets.issue({
		organizationId: 'org-e2e',
		scope,
		studyInstanceUids,
		subject: { kind: 'patient', id: 'patient-e2e' },
		ttlSeconds,
	});

// The encoder is the one the dicom-server image ships (its `openjph` build
// stage, the one the runtime stage copies from): the wrappers run its
// binaries in a container over a shared temporary directory (host limits are
// off in the spec: they would apply to the docker client, not the encoder).
const imageTag = 'dicom-server-htj2k-e2e';
let encoderHome = '';

async function wrapper(name: 'ojph_compress' | 'ojph_expand') {
	const path = join(encoderHome, `bin-${name}`);
	await Bun.write(
		path,
		`#!/bin/sh\nexec docker run --rm -i --entrypoint /out/${name} -v ${encoderHome}:${encoderHome} ${imageTag} "$@"\n`,
	);
	await chmod(path, 0o755);
	return path;
}

beforeAll(async () => {
	encoderHome = await mkdtemp(join(tmpdir(), 'dicom-htj2k-e2e-'));
	await run([
		'docker',
		'build',
		'-q',
		'--target',
		'openjph',
		'-f',
		'apps/dicom-server/Dockerfile',
		'-t',
		imageTag,
		'.',
	]);
	await run(compose('up', '-d', '--build', 'orthanc', 'modality', 'redis'));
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
	const dump = await Bun.file(
		resolve(import.meta.dir, 'synthetic.dump'),
	).text();
	const second = dump.replaceAll('.1139.1', '.1139.2');
	await inModality(
		`cat > /tmp/s1.dump <<'EOF'\n${dump}\nEOF\ncat > /tmp/s2.dump <<'EOF'\n${second}\nEOF\nfor n in 1 2; do dump2dcm +te /tmp/s$n.dump /tmp/s$n.dcm && storescu -aet TESTMOD -aec DICOMHUB orthanc 4242 /tmp/s$n.dcm; done`,
	);
	await waitFor(
		'both studies in Orthanc',
		async () => {
			const { ticket } = await issue('view', [S1, S2]);
			const response = await get('studies', ticket);
			return response.status === 200 && (await response.json()).length === 2;
		},
		20,
		1000,
	);
}, 600_000);

afterAll(async () => {
	redis.close();
	await rm(encoderHome, { recursive: true, force: true });
	// Never `-v`: volumes are kept.
	await run(compose('down'), { allowFail: true });
}, 120_000);

describe('DICOMweb gateway against Orthanc', () => {
	test('serves a viewer-shaped sequence for the ticket studies only', async () => {
		const { ticket, ticketId } = await issue('view', [S1]);
		const dicomJson = { accept: 'application/dicom+json' };

		const studies = await get('studies', ticket, dicomJson);
		expect(studies.status).toBe(200);
		const listed = (await studies.json()) as Array<Record<string, unknown>>;
		expect(listed).toHaveLength(1);
		expect(JSON.stringify(listed)).toContain(S1);
		expect(JSON.stringify(listed)).not.toContain(S2);

		// A client-supplied StudyInstanceUID cannot widen the search.
		const widened = await get(`studies?StudyInstanceUID=${S2}`, ticket);
		expect(widened.status).toBe(204);

		const series = await get(`studies/${S1}/series`, ticket, dicomJson);
		expect(series.status).toBe(200);
		expect(JSON.stringify(await series.json())).toContain(SERIES1);

		const instances = await get(
			`studies/${S1}/series/${SERIES1}/instances`,
			ticket,
			dicomJson,
		);
		expect(instances.status).toBe(200);
		expect(JSON.stringify(await instances.json())).toContain(INSTANCE1);

		const meta = await get(
			`studies/${S1}/series/${SERIES1}/instances/${INSTANCE1}/metadata`,
			ticket,
			dicomJson,
		);
		expect(meta.status).toBe(200);
		const metaText = await meta.text();
		expect(metaText).toContain(INSTANCE1);
		const bulk = /\/bulk\/([0-9a-f]+)/.exec(metaText);
		expect(bulk).not.toBeNull();

		const frame = `studies/${S1}/series/${SERIES1}/instances/${INSTANCE1}/frames/1`;
		const frames = await get(frame, ticket, {
			accept: 'multipart/related; type="application/octet-stream"',
		});
		expect(frames.status).toBe(200);
		expect(frames.headers.get('content-type')).toContain('multipart/related');
		expect((await frames.arrayBuffer()).byteLength).toBeGreaterThan(0);

		// Not transcoded yet: the gateway serves what Orthanc stores.
		const htj2k = await get(frame, ticket, {
			accept:
				'multipart/related; type="application/octet-stream"; transfer-syntax=1.2.840.10008.1.2.4.201',
		});
		expect(htj2k.status).toBe(200);
		await htj2k.arrayBuffer();

		for (const path of [
			`studies/${S1}/series/${SERIES1}/instances/${INSTANCE1}/rendered`,
			`studies/${S1}/series/${SERIES1}/instances/${INSTANCE1}/thumbnail`,
			`studies/${S1}/series/${SERIES1}/instances/${INSTANCE1}/bulk/${bulk?.[1]}`,
		]) {
			const response = await get(path, ticket);
			expect(response.status).toBe(200);
			expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);
		}

		const mine = audit.filter((entry) => entry.ticketId === ticketId);
		expect(mine.length).toBeGreaterThanOrEqual(9);
		expect(mine.every((entry) => entry.status < 400)).toBe(true);
		const framed = mine.find((entry) => entry.path.endsWith('frames/1'));
		expect(framed?.bytes).toBeGreaterThan(0);
	}, 60_000);

	test('metadata never exposes Orthanc, and a BulkDataURI is followed through the relay', async () => {
		const { ticket } = await issue('view', [S1]);
		const instance = `studies/${S1}/series/${SERIES1}/instances/${INSTANCE1}`;

		// Gateway level: links already sit under /v1/dicomweb/.
		const direct = await (
			await get(`${instance}/metadata`, ticket, {
				accept: 'application/dicom+json',
			})
		).text();
		expect(direct).not.toContain('8042');
		expect(direct).not.toContain('/dicom-web/');
		expect(direct).toContain(`/v1/dicomweb/${instance}/bulk/`);

		// Relay level: the browser only sees the BFF's mount prefix.
		const meta = await viaRelay(
			`/api/dicom/${instance}/metadata`,
			ticket,
			'application/dicom+json',
		);
		expect(meta.status).toBe(200);
		const text = await meta.text();
		expect(text).not.toContain('8042');
		expect(text).not.toContain('/v1/dicomweb');
		const uris = [...text.matchAll(/"BulkDataURI":"([^"]+)"/g)].map(
			(m) => m[1] ?? '',
		);
		expect(uris.length).toBeGreaterThan(0);
		for (const uri of uris) expect(uri.startsWith('/api/dicom/')).toBe(true);

		const bulk = await viaRelay(uris[0] ?? '', ticket);
		expect(bulk.status).toBe(200);
		expect((await bulk.arrayBuffer()).byteLength).toBeGreaterThan(0);

		// Search results carry no Orthanc origin either.
		const search = await viaRelay(
			'/api/dicom/studies',
			ticket,
			'application/dicom+json',
		);
		expect(search.status).toBe(200);
		expect(await search.text()).not.toContain('8042');
	}, 60_000);

	test('refuses every route without a ticket and outside the ticket', async () => {
		const path = `studies/${S1}/series/${SERIES1}/instances/${INSTANCE1}/metadata`;
		expect((await get(path)).status).toBe(401);
		expect((await get('studies')).status).toBe(401);
		expect((await get(path, 'tkt_unknown.secret')).status).toBe(401);

		const { ticket } = await issue('view', [S1]);
		// Another study of the same Orthanc: 403, not served.
		const other = await get(
			`studies/${S2}/series/${SERIES2}/instances/${INSTANCE2}/metadata`,
			ticket,
		);
		expect(other.status).toBe(403);
		// A series of another study under the ticket's study: Orthanc's 404.
		const crossed = await get(
			`studies/${S1}/series/${SERIES2}/instances/${INSTANCE2}/metadata`,
			ticket,
		);
		expect(crossed.status).toBe(404);
		// STOW-RS and delete are not served.
		for (const method of ['POST', 'DELETE', 'PUT']) {
			const response = await app.request(`/v1/dicomweb/studies/${S1}`, {
				method,
				headers: { authorization: `DicomTicket ${ticket}` },
			});
			expect(response.status).toBe(405);
		}
	}, 60_000);

	test('a view ticket cannot fetch the archive; a download ticket gets a zip with a DICOMDIR', async () => {
		const view = await issue('view', [S1]);
		expect((await get(`studies/${S1}/archive`, view.ticket)).status).toBe(403);

		const download = await issue('download', [S1]);
		const archive = await get(`studies/${S1}/archive`, download.ticket);
		expect(archive.status).toBe(200);
		expect(archive.headers.get('content-type')).toBe('application/zip');
		const bytes = new Uint8Array(await archive.arrayBuffer());
		expect(String.fromCharCode(...bytes.slice(0, 2))).toBe('PK');
		expect(Buffer.from(bytes).includes('DICOMDIR')).toBe(true);
		// download does not imply view
		expect((await get(`studies/${S1}/metadata`, download.ticket)).status).toBe(
			403,
		);
		const entry = audit.find((e) => e.ticketId === download.ticketId);
		expect(entry?.bytes).toBe(bytes.byteLength);
	}, 60_000);

	test('audit lines carry no ticket secret, patient name or image data', async () => {
		const { ticket } = await issue('view', [S1]);
		const secret = ticket.split('.')[1] ?? '';
		expect(secret.length).toBeGreaterThan(20);
		await get(`studies?PatientName=Test*`, ticket);
		await get(`studies/${S1}/metadata`, ticket);
		const text = JSON.stringify(audit);
		expect(text).not.toContain(secret);
		expect(text).not.toContain('Test^Synthetic');
		expect(text).not.toContain('PatientName');
		// Only these fields are ever logged.
		for (const entry of audit) {
			expect(Object.keys(entry).sort()).toEqual(
				[
					'bytes',
					'durationMs',
					'method',
					'organizationId',
					'outcome',
					'path',
					'status',
					'study',
					'subject',
					'ticketId',
				].sort(),
			);
		}
	}, 60_000);
});

/** The binary parts of a multipart/related answer. */
async function multipartParts(response: Response) {
	const type = response.headers.get('content-type') ?? '';
	const boundary = /boundary="?([^";]+)"?/i.exec(type)?.[1];
	expect(boundary).toBeTruthy();
	const body = Buffer.from(await response.arrayBuffer());
	const delimiter = Buffer.from(`--${boundary}`);
	const parts: Array<{ headers: string; data: Uint8Array }> = [];
	let at = body.indexOf(delimiter);
	while (at >= 0) {
		const start = at + delimiter.length;
		if (body.subarray(start, start + 2).toString() === '--') break;
		const next = body.indexOf(delimiter, start);
		if (next < 0) break;
		const part = body.subarray(start + 2, next - 2); // drop CRLF after the delimiter and before the next
		const split = part.indexOf('\r\n\r\n');
		parts.push({
			headers: part.subarray(0, split).toString(),
			data: new Uint8Array(part.subarray(split + 4)),
		});
		at = next;
	}
	return parts;
}

describe('HTJ2K transcoding against Orthanc and MinIO', () => {
	const htj2kAccept =
		'multipart/related; type="image/jphc"; transfer-syntax=1.2.840.10008.1.2.4.202';
	const frame = (study: string, series: string, instance: string) =>
		`studies/${study}/series/${series}/instances/${instance}/frames/1`;

	test('the image carries the pinned encoder, runs under its limits and refuses nothing it needs', async () => {
		const raw = join(encoderHome, 'probe.yuv');
		await Bun.write(raw, new Uint8Array(32));
		const out = await run([
			'docker',
			'run',
			'--rm',
			'--entrypoint',
			'sh',
			'-v',
			`${encoderHome}:${encoderHome}`,
			imageTag,
			'-c',
			`ulimit -t 20 && ulimit -v ${768 * 1024} && nice -n 10 /out/ojph_compress -i ${raw} -o ${join(encoderHome, 'probe.j2c')} -dims '{4,4}' -num_comps 1 -signed false -bit_depth 16 -downsamp '{1,1}' -num_decomps 2 -reversible true -prog_order RPCL && ls /out`,
		]);
		expect(out.stdout).toContain('LICENSE');
		const bytes = new Uint8Array(
			await Bun.file(join(encoderHome, 'probe.j2c')).arrayBuffer(),
		);
		expect([bytes[0], bytes[1]]).toEqual([0xff, 0x4f]);
	}, 120_000);

	test('a transcoded study serves a decodable HTJ2K frame equal to the stored pixels; another study is served as stored', async () => {
		const { ticket } = await issue('view', [S1, S2]);
		const stored = await multipartParts(
			await get(frame(S1, SERIES1, INSTANCE1), ticket, {
				accept:
					'multipart/related; type="application/octet-stream"; transfer-syntax=*',
			}),
		);
		expect(stored).toHaveLength(1);
		const pixels = stored[0]?.data ?? new Uint8Array();
		expect(pixels.length).toBe(32);

		const transcoder = createTranscoder({
			orthanc,
			store: objects,
			metrics,
			concurrency: 1,
			encoder: createEncoder({
				compressBin: await wrapper('ojph_compress'),
				concurrency: 1,
				timeoutMs: 120_000,
				cpuSeconds: 0,
				memoryMb: 0,
				nice: 0,
				tmpDir: encoderHome,
			}),
		});

		// Before the job runs, S1 is served as stored.
		const before = await get(frame(S1, SERIES1, INSTANCE1), ticket, {
			accept: htj2kAccept,
		});
		expect(before.status).toBe(200);
		const beforeParts = await multipartParts(before);
		expect(beforeParts[0]?.data).toEqual(pixels);

		expect(await transcoder.transcodeStudy(S1)).toEqual({
			status: 'done',
			instances: 1,
			skipped: 0,
		});
		expect(await readdir(encoderHome)).not.toContain('frame.yuv');

		// The viewer-shaped HTJ2K request now gets the stored codestream.
		await Bun.sleep(16_000); // the gateway's manifest cache (15 s) expires
		const served = await get(frame(S1, SERIES1, INSTANCE1), ticket, {
			accept: htj2kAccept,
		});
		expect(served.status).toBe(200);
		expect(served.headers.get('content-type')).toContain(
			'transfer-syntax=1.2.840.10008.1.2.4.202',
		);
		const parts = await multipartParts(served);
		expect(parts).toHaveLength(1);
		expect(parts[0]?.headers).toContain('image/jphc');
		const codestream = parts[0]?.data ?? new Uint8Array();
		expect([codestream[0], codestream[1]]).toEqual([0xff, 0x4f]);
		expect(codestream.length).not.toBe(pixels.length);

		// ...and it decodes to the original samples.
		const input = join(encoderHome, 'served.j2c');
		const decoded = join(encoderHome, 'served.yuv');
		await Bun.write(input, new Uint8Array(codestream));
		await run([await wrapper('ojph_expand'), '-i', input, '-o', decoded]);
		expect(Buffer.from(await Bun.file(decoded).arrayBuffer())).toEqual(
			Buffer.from(pixels),
		);

		// S2 was never transcoded: its HTJ2K request is served as stored.
		const other = await get(frame(S2, SERIES2, INSTANCE2), ticket, {
			accept: htj2kAccept,
		});
		expect(other.status).toBe(200);
		const otherParts = await multipartParts(other);
		expect(otherParts[0]?.data.length).toBe(32);
		expect(other.headers.get('content-type')).not.toContain('image/jphc');

		const text = metrics.render();
		expect(text).toContain('dicom_htj2k_frames_total{result="encoded"} 1');
		expect(text).toContain('dicom_htj2k_requests_total{result="served"} 1');
	}, 300_000);
});

describe('redisTicketStore against a real Redis', () => {
	test('honours the per-record ttl override', async () => {
		// The record outlives the ticket by the grace period (600 s), so an
		// expired ticket reads as expired rather than unknown; the override
		// shortens the 1500 s cache default to ttl + grace.
		const redisTtl = async (ticketId: string) => {
			const keys = (await redis.send('KEYS', [`*${ticketId}*`])) as string[];
			expect(keys).toHaveLength(1);
			return (await redis.ttl(keys[0] as string)) as number;
		};
		const short = await issue('view', [S1], 5);
		const long = await issue('view', [S1], 300);
		expect((await store.get(short.ticketId))?.ticketId).toBe(short.ticketId);
		const shortTtl = await redisTtl(short.ticketId);
		const longTtl = await redisTtl(long.ticketId);
		expect(shortTtl).toBeGreaterThan(590);
		expect(shortTtl).toBeLessThanOrEqual(605);
		expect(longTtl).toBeGreaterThan(890);
		expect(longTtl).toBeLessThanOrEqual(905);
		// Past its own expiry the ticket answers 401 while its record still exists.
		await Bun.sleep(6000);
		expect((await store.get(short.ticketId))?.ticketId).toBe(short.ticketId);
		const expired = await get(`studies/${S1}/metadata`, short.ticket);
		expect(expired.status).toBe(401);
		expect(((await expired.json()) as { code: string }).code).toBe(
			'ticket.expired',
		);
		expect((await get(`studies/${S1}/metadata`, long.ticket)).status).toBe(200);
	}, 30_000);
});
