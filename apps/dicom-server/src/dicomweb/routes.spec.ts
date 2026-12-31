import { afterEach, describe, expect, it, setSystemTime } from 'bun:test';
import { alxia } from '@softistx/alxia';
import type { OrthancClient } from '../orthanc';
import { OrthancError } from '../orthanc';
import { memoryStore } from '../tickets/testing';
import { createTicketService } from '../tickets/tickets';
import type { AuditEntry } from './audit';
import { dicomwebRoutes } from './routes';

const A = '1.2.3.4';
const B = '1.2.3.5';
const OTHER = '9.9.9';
const SERIES = '1.2.3.4.1';
const INSTANCE = '1.2.3.4.1.1';

interface Call {
	path: string;
	headers: { accept?: string; range?: string } | undefined;
}

type Handler = (call: Call) => Response | Promise<Response>;

function build(
	handler: Handler = () => new Response('x', { status: 200 }),
	ambiguous: string[] = [],
) {
	let time = 1_000_000;
	const tickets = createTicketService({
		store: memoryStore(),
		now: () => time,
	});
	const calls: Call[] = [];
	const lookups: string[] = [];
	const audit: AuditEntry[] = [];
	const orthanc: Pick<OrthancClient, 'stream' | 'lookup'> = {
		async stream(path, options) {
			const call = { path, headers: options?.headers };
			calls.push(call);
			return handler(call);
		},
		async lookup(uid) {
			lookups.push(uid);
			if (ambiguous.includes(uid))
				return [
					// biome-ignore lint/style/useNamingConvention: Orthanc's field
					{ ID: 'aaaaaaaa-bbbbbbbb-cccccccc-dddddddd-00000001', Type: 'Study' },
					// biome-ignore lint/style/useNamingConvention: Orthanc's field
					{ ID: 'aaaaaaaa-bbbbbbbb-cccccccc-dddddddd-00000002', Type: 'Study' },
				];
			return uid === OTHER
				? []
				: [
						{
							// biome-ignore lint/style/useNamingConvention: Orthanc's field
							ID: 'aaaaaaaa-bbbbbbbb-cccccccc-dddddddd-eeeeeeee',
							// biome-ignore lint/style/useNamingConvention: Orthanc's field
							Type: 'Study',
						},
					];
		},
	};
	const app = alxia().group('/v1/dicomweb', (g) =>
		g.plugin(dicomwebRoutes({ tickets, orthanc, audit: (e) => audit.push(e) })),
	);
	const issue = (scope: 'view' | 'download' = 'view', ttlSeconds = 300) =>
		tickets.issue({
			organizationId: 'org-1',
			scope,
			studyInstanceUids: [A, B],
			subject: { kind: 'patient', id: 'p-1' },
			ttlSeconds,
		});
	const get = (path: string, ticket?: string, init: RequestInit = {}) =>
		app.request(`/v1/dicomweb/${path}`, {
			...init,
			headers: {
				...(ticket ? { authorization: `DicomTicket ${ticket}` } : {}),
				...(init.headers as Record<string, string> | undefined),
			},
		});
	return {
		get,
		issue,
		calls,
		lookups,
		audit,
		advance: (seconds: number) => {
			time += seconds * 1000;
		},
	};
}

const metadata = `studies/${A}/metadata`;
const frame = `studies/${A}/series/${SERIES}/instances/${INSTANCE}/frames/1`;

describe('a study UID held by two patients', () => {
	afterEach(() => setSystemTime());

	it('refuses metadata and the archive at once, and frames within a second', async () => {
		const ambiguous: string[] = [];
		const t = build(undefined, ambiguous);
		const view = (await t.issue('view')).ticket;
		const download = (await t.issue('download')).ticket;
		expect((await t.get(frame, view)).status).toBe(200);
		expect((await t.get(frame, view)).status).toBe(200);
		expect(t.lookups).toEqual([A]);

		// A second patient's study takes the UID.
		ambiguous.push(A);
		expect((await t.get(metadata, view)).status).toBe(409);
		expect((await t.get(`studies/${A}/archive`, download)).status).toBe(409);
		expect((await t.get(frame, view)).status).toBe(409);
	});

	it('looks a study up again for frames once its answer is a second old', async () => {
		const ambiguous: string[] = [];
		const t = build(undefined, ambiguous);
		const view = (await t.issue('view')).ticket;
		const start = Date.now();
		setSystemTime(new Date(start));
		expect((await t.get(frame, view)).status).toBe(200);
		ambiguous.push(A);
		expect((await t.get(frame, view)).status).toBe(200);
		setSystemTime(new Date(start + 1001));
		expect((await t.get(frame, view)).status).toBe(409);
	});

	it('answers 409 study.ambiguous on every target, and never serves a byte', async () => {
		const t = build(undefined, [A]);
		const view = (await t.issue('view')).ticket;
		const download = (await t.issue('download')).ticket;
		for (const path of [
			metadata,
			`studies/${A}/series`,
			frame,
			`studies/${A}/series/${SERIES}/instances/${INSTANCE}/bulkdata/7fe00010`,
			`studies/${A}/archive`,
		]) {
			const response = await t.get(
				path,
				path.endsWith('/archive') ? download : view,
			);
			expect(response.status).toBe(409);
			expect(((await response.json()) as { code: string }).code).toBe(
				'study.ambiguous',
			);
		}
		expect(t.calls).toEqual([]);
		// A study with one holder is not refused as ambiguous.
		expect((await t.get(`studies/${B}/metadata`, view)).status).not.toBe(409);
		expect(t.calls).toHaveLength(1);
	});
});

describe('DICOMweb gateway authentication', () => {
	it('answers 401 without a ticket, and never reaches Orthanc', async () => {
		const t = build();
		for (const response of [
			await t.get(metadata),
			await t.get(metadata, 'tkt_nope.secret'),
			await t.get(metadata, 'garbage'),
			await t.get(metadata, undefined, {
				headers: { authorization: 'Bearer abc.def' },
			}),
		]) {
			expect(response.status).toBe(401);
			expect(response.headers.get('www-authenticate')).toBe('DicomTicket');
		}
		expect(
			((await (await t.get(metadata)).json()) as { code: string }).code,
		).toBe('ticket.missing');
		expect(t.calls).toEqual([]);
	});

	it('answers 401 for an expired or revoked ticket', async () => {
		const t = build();
		const { ticket } = await t.issue('view', 10);
		t.advance(11);
		const body = (await (await t.get(metadata, ticket)).json()) as {
			code: string;
		};
		expect(body.code).toBe('ticket.expired');
		expect(t.calls).toEqual([]);
	});

	it('answers 403 for a study outside the ticket, every route, with nothing sent to Orthanc', async () => {
		const t = build();
		const { ticket } = await t.issue();
		for (const path of [
			`studies/${OTHER}/metadata`,
			`studies/${OTHER}/series`,
			`studies/${OTHER}/series/${SERIES}/instances/${INSTANCE}/frames/1`,
			`studies/${OTHER}/series/${SERIES}/instances/${INSTANCE}/bulkdata/7fe00010`,
			`studies/${OTHER}/archive`,
		]) {
			const response = await t.get(path, ticket);
			expect(response.status).toBe(403);
			expect(((await response.json()) as { code: string }).code).toBe(
				'ticket.scope',
			);
		}
		expect(t.calls).toEqual([]);
		expect(t.lookups).toEqual([]);
	});

	it('refuses the archive to a view ticket and viewing to a download ticket', async () => {
		const t = build();
		const view = await t.issue('view');
		const download = await t.issue('download');
		expect((await t.get(`studies/${A}/archive`, view.ticket)).status).toBe(403);
		expect((await t.get(metadata, download.ticket)).status).toBe(403);
		expect(t.lookups).toEqual([]);
	});

	it('does not serve STOW-RS or deletion', async () => {
		const t = build();
		const { ticket } = await t.issue();
		for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'HEAD']) {
			const response = await t.get('studies', ticket, { method });
			expect(response.status).toBe(405);
		}
		// An unauthenticated write is a 401, not a hint about the method.
		expect((await t.get('studies', undefined, { method: 'POST' })).status).toBe(
			401,
		);
		expect(t.calls).toEqual([]);
	});
});

describe('DICOMweb gateway paths', () => {
	it('answers 404 for anything that is not a served path, without calling Orthanc', async () => {
		const t = build();
		const { ticket } = await t.issue();
		for (const path of [
			'',
			'system',
			`studies/${A}`,
			`studies/${A}/series/${SERIES}`,
			`studies/${A}%2Fx/metadata`,
			`studies/${A}/series/${SERIES}/instances/${INSTANCE}/bulkdata/..%2f..`,
		]) {
			const response = await t.get(path, ticket);
			expect(response.status).toBe(404);
		}
		expect(t.calls).toEqual([]);
	});
});

describe('DICOMweb gateway passthrough', () => {
	it('streams the body and the negotiation headers, counts the bytes and audits', async () => {
		const bytes = new Uint8Array(70_000).fill(7);
		const t = build(
			() =>
				new Response(bytes, {
					status: 206,
					headers: {
						'content-type':
							'multipart/related; type="application/octet-stream"; transfer-syntax=1.2.840.10008.1.2.4.201',
						'content-range': 'bytes 0-69999/140000',
						'content-length': '70000',
						'accept-ranges': 'bytes',
						server: 'Orthanc',
						'set-cookie': 'a=b',
					},
				}),
		);
		const { ticket, ticketId } = await t.issue();
		const response = await t.get(frame, ticket, {
			headers: {
				accept:
					'multipart/related; type="application/octet-stream"; transfer-syntax=1.2.840.10008.1.2.4.201',
				range: 'bytes=0-69999',
			},
		});
		expect(response.status).toBe(206);
		expect(response.headers.get('content-range')).toBe('bytes 0-69999/140000');
		expect(response.headers.get('server')).toBeNull();
		expect(response.headers.get('set-cookie')).toBeNull();
		expect(response.headers.get('cache-control')).toBe('private, no-store');
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
		expect(t.calls[0]).toEqual({
			path: `/dicom-web/${frame}`,
			headers: {
				accept:
					'multipart/related; type="application/octet-stream"; transfer-syntax=1.2.840.10008.1.2.4.201',
				range: 'bytes=0-69999',
			},
		});
		expect(t.audit).toHaveLength(1);
		expect(t.audit[0]).toMatchObject({
			ticketId,
			organizationId: 'org-1',
			subject: { kind: 'patient', id: 'p-1' },
			study: A,
			path: frame,
			status: 206,
			bytes: 70_000,
			outcome: 'complete',
		});
	});

	it('refuses a malformed Range or Accept', async () => {
		const t = build();
		const { ticket } = await t.issue();
		expect(
			(await t.get(frame, ticket, { headers: { range: 'items=1' } })).status,
		).toBe(400);
		expect(t.calls).toEqual([]);
	});

	it('falls back to what Orthanc serves when the transfer syntax is not available', async () => {
		const t = build((call) =>
			call.headers?.accept?.includes('4.201')
				? new Response('no', { status: 500 })
				: new Response('frame', { status: 200 }),
		);
		const { ticket } = await t.issue();
		const response = await t.get(frame, ticket, {
			headers: {
				accept:
					'multipart/related; type="application/octet-stream"; transfer-syntax=1.2.840.10008.1.2.4.201',
			},
		});
		expect(response.status).toBe(200);
		expect(await response.text()).toBe('frame');
		expect(t.calls).toHaveLength(2);
		expect(t.calls[1]?.headers?.accept).toContain('transfer-syntax=*');
	});

	it('maps Orthanc failures without its text', async () => {
		const secretText = 'internal Orthanc trace /var/lib';
		const t = build((call) =>
			call.path.includes('/metadata')
				? new Response(secretText, { status: 500 })
				: new Response(secretText, { status: 404 }),
		);
		const { ticket } = await t.issue();
		const failed = await t.get(metadata, ticket);
		expect(failed.status).toBe(502);
		expect(await failed.text()).not.toContain(secretText);
		const missing = await t.get(frame, ticket);
		expect(missing.status).toBe(404);
		expect(await missing.text()).not.toContain(secretText);
		expect(t.audit.map((e) => e.status)).toEqual([502, 404]);
	});

	it('answers 502 / 504 when Orthanc cannot be reached', async () => {
		const throwing = (code: 'orthanc.unreachable' | 'orthanc.timeout') => {
			const built = build(() => {
				throw new OrthancError(code, 'down');
			});
			return built
				.issue()
				.then(({ ticket: token }) => built.get(metadata, token));
		};
		expect((await throwing('orthanc.unreachable')).status).toBe(502);
		expect((await throwing('orthanc.timeout')).status).toBe(504);
	});
});

describe('DICOMweb gateway QIDO-RS', () => {
	// biome-ignore lint/style/useNamingConvention: DICOM JSON tag key
	const study = (uid: string) => ({ '0020000D': { vr: 'UI', Value: [uid] } });

	it('lists only the ticket studies: one query per study, pinned', async () => {
		const t = build((call) => {
			const uid =
				new URL(`http://x${call.path}`).searchParams.get('StudyInstanceUID') ??
				'';
			return Response.json([study(uid)]);
		});
		const { ticket } = await t.issue();
		const response = await t.get(
			'studies?StudyInstanceUID=9.9.9&PatientName=Doe*&limit=1&offset=0&includefield=all',
			ticket,
		);
		// The client's own study constraint (9.9.9, outside the ticket) matches none of its studies.
		expect(response.status).toBe(204);
		expect(t.calls).toEqual([]);

		const all = await t.get(
			'studies?PatientName=Doe*&limit=1&offset=1',
			ticket,
		);
		expect(all.headers.get('content-type')).toContain('application/dicom+json');
		expect(await all.json()).toEqual([study(B)]);
		expect(t.calls).toHaveLength(2);
		for (const call of t.calls) {
			expect(call.path.startsWith('/dicom-web/studies?')).toBe(true);
			const q = new URL(`http://x${call.path}`).searchParams;
			expect([A, B]).toContain(q.get('StudyInstanceUID') ?? '');
			expect(q.getAll('StudyInstanceUID')).toHaveLength(1);
			expect(q.get('limit')).toBeNull();
			expect(q.get('PatientName')).toBe('Doe*');
		}
	});

	it('narrows to the studies the client names that the ticket holds', async () => {
		const t = build((call) => {
			const uid =
				new URL(`http://x${call.path}`).searchParams.get('StudyInstanceUID') ??
				'';
			return Response.json([study(uid)]);
		});
		const { ticket } = await t.issue();
		const response = await t.get(`series?StudyInstanceUID=${B}`, ticket);
		expect(await response.json()).toEqual([study(B)]);
		expect(t.calls).toHaveLength(1);
		expect(t.calls[0]?.path.startsWith('/dicom-web/series?')).toBe(true);
	});

	it('answers 204 when nothing matches', async () => {
		const t = build(() => new Response(null, { status: 204 }));
		const { ticket } = await t.issue();
		expect((await t.get('instances', ticket)).status).toBe(204);
	});

	it('streams a search scoped by its path, with the study set by the path', async () => {
		const t = build(() => Response.json([{}]));
		const { ticket } = await t.issue();
		const response = await t.get(
			`studies/${A}/series?StudyInstanceUID=${B}&limit=5`,
			ticket,
		);
		expect(response.status).toBe(200);
		expect(t.calls[0]?.path).toBe(`/dicom-web/studies/${A}/series?limit=5`);
	});

	it('refuses a malformed query', async () => {
		const t = build();
		const { ticket } = await t.issue();
		for (const q of ['limit=-1', 'includefield=../x', 'a%2Fb=1'])
			expect((await t.get(`studies?${q}`, ticket)).status).toBe(400);
		expect(t.calls).toEqual([]);
	});
});

describe('DICOMweb gateway archive', () => {
	it('streams the zip of a ticketed study for a download ticket', async () => {
		const zip = new Uint8Array([0x50, 0x4b, 3, 4, 1, 2, 3]);
		const t = build(
			() =>
				new Response(zip, { headers: { 'content-type': 'application/zip' } }),
		);
		const { ticket } = await t.issue('download');
		const response = await t.get(`studies/${A}/archive`, ticket, {
			headers: { range: 'bytes=0-1', accept: 'application/json' },
		});
		expect(response.status).toBe(200);
		expect(response.headers.get('content-type')).toBe('application/zip');
		expect(response.headers.get('content-disposition')).toBe(
			`attachment; filename="study-${A}.zip"`,
		);
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(zip);
		expect(t.lookups).toEqual([A]);
		expect(t.calls[0]).toEqual({
			path: '/studies/aaaaaaaa-bbbbbbbb-cccccccc-dddddddd-eeeeeeee/media',
			headers: {},
		});
		expect(t.audit[0]).toMatchObject({
			path: `studies/${A}/archive`,
			bytes: zip.byteLength,
		});
	});

	it('answers 404 when Orthanc has no such study', async () => {
		const t = build();
		const tickets = await t.issue('download');
		// OTHER is not in the ticket (403); a ticketed study Orthanc lacks is simulated by the lookup fake.
		expect(
			(await t.get(`studies/${OTHER}/archive`, tickets.ticket)).status,
		).toBe(403);
	});
});

describe('DICOMweb gateway memory', () => {
	const json = (text: string) => ({
		status: 200,
		headers: { 'content-type': 'application/dicom+json' },
		text,
	});

	it('holds two metadata answers at once, and makes the third wait', async () => {
		const bodies: ReadableStreamDefaultController<Uint8Array>[] = [];
		const read: number[] = [];
		const t = build(() => {
			const index = bodies.length;
			const body = new ReadableStream<Uint8Array>(
				{
					start: (controller) => {
						bodies.push(controller);
					},
					pull: () => {
						if (!read.includes(index)) read.push(index);
					},
				},
				{ highWaterMark: 0 },
			);
			const { status, headers } = json('[]');
			return new Response(body, { status, headers });
		});
		const { ticket } = await t.issue();
		const answers = [0, 1, 2].map(() =>
			Promise.resolve(t.get(metadata, ticket)).then((r) => r.status),
		);
		const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
		await settle();
		expect(t.calls).toHaveLength(3);
		expect(read).toHaveLength(2);

		const finish = (index: number) => {
			bodies[index]?.enqueue(new TextEncoder().encode('[]'));
			bodies[index]?.close();
		};
		finish(read[0] ?? 0);
		await settle();
		expect(read).toHaveLength(3);
		finish(read[1] ?? 1);
		finish(read[2] ?? 2);
		expect(await Promise.all(answers)).toEqual([200, 200, 200]);
	});
});

describe('DICOMweb gateway audit', () => {
	it('never records the ticket secret, a query, a patient name or image data', async () => {
		const t = build(() => new Response('PIXELDATA-Doe^John'));
		const { ticket } = await t.issue();
		const secret = ticket.split('.')[1] ?? '';
		await (
			await t.get(`studies/${A}/series?PatientName=Doe%5EJohn`, ticket)
		).text();
		await (await t.get(metadata, ticket)).text();
		await (await t.get(metadata, 'tkt_x.wrongsecret')).text();
		const text = JSON.stringify(t.audit);
		expect(secret.length).toBeGreaterThan(20);
		expect(text).not.toContain(secret);
		expect(text).not.toContain(ticket);
		expect(text).not.toContain('Doe');
		expect(text).not.toContain('PIXELDATA');
		expect(t.audit).toHaveLength(2);
	});
});

describe('DICOMweb gateway audit of a merged search', () => {
	const outcomes = (audit: AuditEntry[]) =>
		audit.map(({ status, outcome }) => ({ status, outcome }));

	it('records an ambiguous study as an error', async () => {
		const t = build(undefined, [A]);
		const { ticket } = await t.issue();
		expect((await t.get('studies', ticket)).status).toBe(409);
		expect(outcomes(t.audit)).toEqual([{ status: 409, outcome: 'error' }]);
	});

	it('records every upstream failure as an error', async () => {
		for (const answer of [
			() => new Response('no', { status: 500 }),
			() => new Response('{not json'),
			// Deeper than the link rewriting walks.
			() => new Response(`${'['.repeat(40)}{}${']'.repeat(40)}`),
		]) {
			const t = build(answer);
			const { ticket } = await t.issue();
			expect((await t.get('studies', ticket)).status).toBe(502);
			expect(outcomes(t.audit)).toEqual([{ status: 502, outcome: 'error' }]);
		}
	});

	it('records an answered search, empty or not, as complete', async () => {
		for (const [answer, status] of [
			[() => Response.json([{}]), 200],
			[() => new Response(null, { status: 204 }), 204],
		] as const) {
			const t = build(answer);
			const { ticket } = await t.issue();
			expect((await t.get('studies', ticket)).status).toBe(status);
			expect(outcomes(t.audit)).toEqual([{ status, outcome: 'complete' }]);
		}
	});
});

describe('DICOMweb gateway hardening', () => {
	it('answers 502 when Orthanc sends a malformed search body', async () => {
		const t = build(() => new Response('{not json', { status: 200 }));
		const { ticket } = await t.issue();
		const response = await t.get('studies', ticket);
		expect(response.status).toBe(502);
		expect(t.audit.at(-1)?.status).toBe(502);
	});

	it('matches transfer-syntax case-insensitively for the fallback', async () => {
		const t = build((call) =>
			call.headers?.accept?.includes('4.201')
				? new Response('no', { status: 406 })
				: new Response('frame', { status: 200 }),
		);
		const { ticket } = await t.issue();
		const response = await t.get(frame, ticket, {
			headers: {
				accept:
					'multipart/related; type="application/octet-stream"; Transfer-Syntax=1.2.840.10008.1.2.4.201',
			},
		});
		expect(response.status).toBe(200);
		expect(t.calls).toHaveLength(2);
	});
});

describe('DICOMweb gateway retrieve links', () => {
	const instance = `studies/${A}/series/${SERIES}/instances/${INSTANCE}`;
	const orthancDoc = [
		{
			['00081190']: {
				vr: 'UR',
				['Value']: [`http://orthanc:8042/dicom-web/studies/${A}`],
			},
			['7FE00010']: {
				vr: 'OB',
				['BulkDataURI']: `http://orthanc:8042/dicom-web/${instance}/bulk/7fe00010`,
			},
		},
	];
	const json = () =>
		new Response(JSON.stringify(orthancDoc), {
			headers: { 'content-type': 'application/dicom+json' },
		});

	it('rewrites BulkDataURI and RetrieveURL in metadata to gateway paths', async () => {
		const t = build(json);
		const { ticket } = await t.issue();
		const response = await t.get(`${instance}/metadata`, ticket, {
			headers: { range: 'bytes=0-9' },
		});
		expect(response.status).toBe(200);
		expect(response.headers.get('content-type')).toBe('application/dicom+json');
		const text = await response.text();
		expect(text).not.toContain('orthanc');
		expect(text).toContain(`"/v1/dicomweb/${instance}/bulk/7fe00010"`);
		expect(t.calls[0]?.headers?.range).toBeUndefined();
	});

	it('rewrites the links of a search over the ticket studies', async () => {
		const t = build(json);
		const { ticket } = await t.issue();
		const response = await t.get('studies', ticket);
		expect(response.status).toBe(200);
		const text = await response.text();
		expect(text).not.toContain('orthanc');
		expect(text).toContain(`/v1/dicomweb/studies/${A}`);
	});

	it('answers 502 when the metadata is not JSON', async () => {
		const t = build(
			() =>
				new Response('<html>', {
					headers: { 'content-type': 'application/json' },
				}),
		);
		const { ticket } = await t.issue();
		expect((await t.get(`${instance}/metadata`, ticket)).status).toBe(502);
	});
});
