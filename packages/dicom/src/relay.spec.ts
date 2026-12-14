// biome-ignore-all lint/style/useNamingConvention: DICOM JSON keys (BulkDataURI, tags)
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createDicomRelay } from './relay';

const STUDY = '1.2.3';
const FRAME = `studies/${STUDY}/series/1.2.3.1/instances/1.2.3.1.1/frames/1`;
const pixels = new Uint8Array(200_000).map((_, i) => i % 251);

interface Seen {
	path: string;
	headers: Record<string, string>;
}
const seen: Seen[] = [];

let dicomServer: ReturnType<typeof Bun.serve>;
let bff: ReturnType<typeof Bun.serve>;
let origin: string;

beforeAll(() => {
	dicomServer = Bun.serve({
		port: 0,
		fetch(request) {
			const url = new URL(request.url);
			seen.push({
				path: url.pathname + url.search,
				headers: Object.fromEntries(request.headers),
			});
			const auth = request.headers.get('authorization');
			if (auth !== 'DicomTicket good.ticket')
				return Response.json(
					{ code: 'ticket.invalid', message: 'nope' },
					{ status: 401, headers: { 'www-authenticate': 'DicomTicket' } },
				);
			if (url.pathname.endsWith('/metadata'))
				return new Response(
					JSON.stringify([
						{
							'00081190': {
								vr: 'UR',
								Value: [`/v1/dicomweb/studies/${STUDY}`],
							},
							'7FE00010': {
								vr: 'OB',
								BulkDataURI: `/v1/dicomweb/studies/${STUDY}/series/1.2.3.1/instances/1.2.3.1.1/bulk/7fe00010`,
							},
						},
					]),
					{
						headers: {
							'content-type': 'application/dicom+json',
							'set-cookie': 'sid=1',
						},
					},
				);
			if (url.pathname.endsWith('/missing'))
				return Response.json({ code: 'study.not-found' }, { status: 404 });
			if (url.pathname.endsWith('/forbidden'))
				return Response.json({ code: 'ticket.scope' }, { status: 403 });
			const range = request.headers.get('range');
			if (range === 'bytes=10-19')
				return new Response(pixels.slice(10, 20), {
					status: 206,
					headers: {
						'content-type': 'application/octet-stream',
						'content-range': `bytes 10-19/${pixels.length}`,
						'accept-ranges': 'bytes',
					},
				});
			return new Response(pixels, {
				headers: {
					'content-type':
						'multipart/related; type="application/octet-stream"; transfer-syntax=1.2.840.10008.1.2.4.201',
					'content-length': String(pixels.length),
					server: 'dicom-server',
				},
			});
		},
	});
	const relay = createDicomRelay({
		baseUrl: `http://127.0.0.1:${dicomServer.port}`,
		mountPrefix: '/api/dicom',
		timeoutMs: 2000,
	});
	bff = Bun.serve({
		port: 0,
		fetch: (request) => relay(request),
	});
	origin = `http://127.0.0.1:${bff.port}`;
});

afterAll(() => {
	bff.stop(true);
	dicomServer.stop(true);
});

const get = (path: string, headers: Record<string, string> = {}) =>
	fetch(`${origin}/api/dicom/${path}`, {
		headers: { 'x-dicom-ticket': 'good.ticket', ...headers },
	});

describe('createDicomRelay', () => {
	test('relays a WADO-RS frame byte for byte, with the negotiation headers', async () => {
		seen.length = 0;
		const accept =
			'multipart/related; type="application/octet-stream"; transfer-syntax=1.2.840.10008.1.2.4.201';
		const response = await get(FRAME, { accept });
		expect(response.status).toBe(200);
		expect(response.headers.get('content-type')).toContain(
			'transfer-syntax=1.2.840.10008.1.2.4.201',
		);
		expect(response.headers.get('server')).toBeNull();
		expect(response.headers.get('cache-control')).toBe('private, no-store');
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(pixels);
		expect(seen[0]?.path).toBe(`/v1/dicomweb/${FRAME}`);
		expect(seen[0]?.headers['accept']).toBe(accept);
		expect(seen[0]?.headers['authorization']).toBe('DicomTicket good.ticket');
	});

	test('passes Range and a 206 untouched', async () => {
		const response = await get(FRAME, { range: 'bytes=10-19' });
		expect(response.status).toBe(206);
		expect(response.headers.get('content-range')).toBe(
			`bytes 10-19/${pixels.length}`,
		);
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(
			pixels.slice(10, 20),
		);
	});

	test('relays a 401 unchanged, and 403 and 404 with their bodies', async () => {
		const bad = await fetch(`${origin}/api/dicom/${FRAME}`, {
			headers: { 'x-dicom-ticket': 'bad.ticket' },
		});
		expect(bad.status).toBe(401);
		expect(bad.headers.get('www-authenticate')).toBe('DicomTicket');
		expect(await bad.json()).toEqual({
			code: 'ticket.invalid',
			message: 'nope',
		});
		const forbidden = await get('studies/9.9/forbidden');
		expect(forbidden.status).toBe(403);
		expect(await forbidden.json()).toEqual({ code: 'ticket.scope' });
		const missing = await get('studies/9.9/missing');
		expect(missing.status).toBe(404);
		expect(await missing.json()).toEqual({ code: 'study.not-found' });
	});

	test('answers 401 itself, without calling upstream, when the ticket is missing', async () => {
		seen.length = 0;
		const response = await fetch(`${origin}/api/dicom/${FRAME}`);
		expect(response.status).toBe(401);
		expect(((await response.json()) as { code: string }).code).toBe(
			'ticket.missing',
		);
		expect(seen).toEqual([]);
	});

	test('never forwards cookies or other headers, and never returns set-cookie', async () => {
		seen.length = 0;
		const response = await get(`studies/${STUDY}/metadata`, {
			cookie: 'session=secret',
			'x-forwarded-for': '1.2.3.4',
			'proxy-authorization': 'Basic abc',
		});
		expect(response.status).toBe(200);
		expect(response.headers.get('set-cookie')).toBeNull();
		const headers = seen[0]?.headers ?? {};
		expect(headers['cookie']).toBeUndefined();
		expect(headers['x-forwarded-for']).toBeUndefined();
		expect(headers['proxy-authorization']).toBeUndefined();
		expect(headers['x-dicom-ticket']).toBeUndefined();
		expect(headers['authorization']).toBe('DicomTicket good.ticket');
	});

	test('rewrites retrieve links to the mount prefix', async () => {
		const response = await get(`studies/${STUDY}/metadata`);
		const text = await response.text();
		expect(text).not.toContain('/v1/dicomweb');
		const [doc] = JSON.parse(text) as Array<
			Record<string, { BulkDataURI?: string; Value?: string[] }>
		>;
		expect(doc?.['00081190']?.Value).toEqual([`/api/dicom/studies/${STUDY}`]);
		expect(doc?.['7FE00010']?.BulkDataURI).toBe(
			`/api/dicom/studies/${STUDY}/series/1.2.3.1/instances/1.2.3.1.1/bulk/7fe00010`,
		);
		expect(response.headers.get('content-length')).toBe(
			String(new TextEncoder().encode(text).length),
		);
	});

	test('refuses paths that escape, other methods and a malformed ticket', async () => {
		seen.length = 0;
		for (const path of [
			'studies/1.2%5Cx',
			'studies/1.2%2Fx',
			'studies//1.2',
			'',
		]) {
			const response = await get(path);
			expect(response.status).toBe(404);
		}
		const post = await fetch(`${origin}/api/dicom/studies`, {
			method: 'POST',
			headers: { 'x-dicom-ticket': 'good.ticket' },
		});
		expect(post.status).toBe(405);
		const odd = await get('studies', { 'x-dicom-ticket': 'a b' });
		expect(odd.status).toBe(400);
		const outside = await fetch(`${origin}/other/studies`, {
			headers: { 'x-dicom-ticket': 'good.ticket' },
		});
		expect(outside.status).toBe(404);
		expect(seen).toEqual([]);
	});

	test('streams without buffering: the first chunk arrives before the upstream ends', async () => {
		let release: () => void = () => undefined;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const slow = Bun.serve({
			port: 0,
			fetch: () =>
				new Response(
					new ReadableStream({
						async start(controller) {
							controller.enqueue(new Uint8Array([1, 2, 3]));
							await gate;
							controller.enqueue(new Uint8Array([4]));
							controller.close();
						},
					}),
					{ headers: { 'content-type': 'application/octet-stream' } },
				),
		});
		try {
			const relay = createDicomRelay({
				baseUrl: `http://127.0.0.1:${slow.port}`,
				mountPrefix: '/r',
			});
			const response = await relay(
				new Request('http://app.test/r/studies/1/bulk', {
					headers: { 'x-dicom-ticket': 't' },
				}),
			);
			const reader = response.body?.getReader();
			const first = await reader?.read();
			expect(first?.value).toEqual(new Uint8Array([1, 2, 3]));
			release();
			const second = await reader?.read();
			expect(second?.value).toEqual(new Uint8Array([4]));
		} finally {
			slow.stop(true);
		}
	});

	test('maps an unreachable or slow upstream to 502 and 504, never leaking the ticket', async () => {
		const down = createDicomRelay({
			baseUrl: 'http://127.0.0.1:1',
			mountPrefix: '/r',
		});
		const response = await down(
			new Request('http://app.test/r/studies', {
				headers: { 'x-dicom-ticket': 'secret.value' },
			}),
		);
		expect(response.status).toBe(502);
		expect(await response.text()).not.toContain('secret');

		const hang = Bun.serve({
			port: 0,
			fetch: () => new Promise<Response>(() => undefined),
		});
		try {
			const relay = createDicomRelay({
				baseUrl: `http://127.0.0.1:${hang.port}`,
				mountPrefix: '/r',
				timeoutMs: 100,
			});
			const slow = await relay(
				new Request('http://app.test/r/studies', {
					headers: { 'x-dicom-ticket': 't' },
				}),
			);
			expect(slow.status).toBe(504);
		} finally {
			hang.stop(true);
		}
	});

	test('refuses metadata nested too deep and drops foreign links', async () => {
		let deep: unknown = { ['BulkDataURI']: '/v1/dicomweb/studies/1/bulk/a' };
		for (let i = 0; i < 40; i++) deep = { child: [deep] };
		const hostile = [
			{ ['BulkDataURI']: 'http://evil.example/x' },
			{ ['BulkDataURI']: '/v1/dicomweb/../x' },
		];
		for (const [doc, status] of [
			[deep, 502],
			[hostile, 200],
		] as const) {
			const up = Bun.serve({
				port: 0,
				fetch: () =>
					Response.json(doc, {
						headers: { 'content-type': 'application/dicom+json' },
					}),
			});
			try {
				const relay = createDicomRelay({
					baseUrl: `http://127.0.0.1:${up.port}`,
					mountPrefix: '/r',
				});
				const response = await relay(
					new Request('http://app.test/r/studies/1/metadata', {
						headers: { 'x-dicom-ticket': 't' },
					}),
				);
				expect(response.status).toBe(status);
				if (status === 200)
					expect(await response.text()).not.toContain('BulkDataURI');
			} finally {
				up.stop(true);
			}
		}
	});

	test('refuses a bad configuration', () => {
		expect(() =>
			createDicomRelay({ baseUrl: 'ftp://x', mountPrefix: '/a' }),
		).toThrow();
		expect(() =>
			createDicomRelay({ baseUrl: 'http://x', mountPrefix: 'a' }),
		).toThrow();
		expect(() =>
			createDicomRelay({ baseUrl: 'http://x', mountPrefix: '//evil' }),
		).toThrow();
	});
});
