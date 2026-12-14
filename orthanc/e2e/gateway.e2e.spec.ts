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
import { resolve } from 'node:path';
import { RedisClient } from 'bun';
import { createApp } from '../../apps/dicom-server/src/app';
import type { AuditEntry } from '../../apps/dicom-server/src/dicomweb/audit';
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
	metrics: createMetrics(),
	tickets,
	checks: {},
	healthTimeoutMs: 1000,
	// The worklist routes are not exercised here.
	worklist: createWorklistStore({ directory: '/nonexistent', uidRoot: '2.25' }),
	dicomweb: {
		orthanc: createOrthancClient({
			url: orthancUrl,
			user: restUser,
			password: restPassword,
			timeoutMs: 30_000,
		}),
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

beforeAll(async () => {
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

		// HTJ2K is slice 8: the gateway falls back to what Orthanc serves.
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
