import { describe, expect, it } from 'bun:test';
import { createOrthancClient, OrthancError } from './orthanc';

function client(
	fake: (url: string, init: RequestInit) => Promise<Response> | Response,
	timeoutMs = 200,
) {
	return createOrthancClient({
		url: 'http://orthanc:8042/',
		user: 'dicom-server',
		password: 'pw',
		timeoutMs,
		fetch: (async (url: string, init: RequestInit) =>
			fake(url, init)) as unknown as typeof fetch,
	});
}

async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
	try {
		await promise;
	} catch (error) {
		if (error instanceof OrthancError) return error.code;
		throw error;
	}
	return undefined;
}

describe('orthanc client', () => {
	it('sends basic auth from its options and parses JSON', async () => {
		let seen: { url: string; authorization: string | null } | undefined;
		const orthanc = client((url, init) => {
			seen = {
				url,
				authorization: new Headers(init.headers).get('authorization'),
			};
			return Response.json({ Version: '1.12' });
		});
		expect(await orthanc.getJson('/system')).toEqual({ Version: '1.12' });
		expect(seen?.url).toBe('http://orthanc:8042/system');
		expect(seen?.authorization).toBe(
			`Basic ${Buffer.from('dicom-server:pw').toString('base64')}`,
		);
	});

	it('posts a JSON body', async () => {
		let body: unknown;
		const orthanc = client(async (_url, init) => {
			body = JSON.parse(String(init.body));
			return Response.json([]);
		});
		await orthanc.postJson('/tools/find', { Level: 'Study' });
		expect(body).toEqual({ Level: 'Study' });
	});

	it('types the failures', async () => {
		expect(
			await codeOf(client(() => new Response('no', { status: 401 })).ping()),
		).toBe('orthanc.unauthorized');
		expect(
			await codeOf(
				client(() => new Response('no', { status: 404 })).getJson('/x'),
			),
		).toBe('orthanc.not-found');
		expect(
			await codeOf(
				client(() => new Response('no', { status: 400 })).getJson('/x'),
			),
		).toBe('orthanc.rejected');
		expect(
			await codeOf(
				client(() => new Response('no', { status: 503 })).getJson('/x'),
			),
		).toBe('orthanc.failed');
		expect(
			await codeOf(client(() => new Response('<html>')).getJson('/x')),
		).toBe('orthanc.bad-response');
		expect(
			await codeOf(
				client(() => {
					throw new TypeError('connect ECONNREFUSED');
				}).ping(),
			),
		).toBe('orthanc.unreachable');
	});

	it('times out a call that does not answer', async () => {
		const orthanc = client(
			(_url, init) =>
				new Promise<Response>((_resolve, reject) => {
					init.signal?.addEventListener('abort', () =>
						reject(init.signal?.reason),
					);
				}),
			30,
		);
		expect(await codeOf(orthanc.ping())).toBe('orthanc.timeout');
	});

	it('tells a timeout from an unreachable Orthanc on lookup and store', async () => {
		const failing = (error: Error) =>
			client(() => {
				throw error;
			});
		const timedOut = failing(new DOMException('timed out', 'TimeoutError'));
		expect(await codeOf(timedOut.lookup('1.2.3'))).toBe('orthanc.timeout');
		expect(await codeOf(timedOut.postInstance(new Uint8Array(1)))).toBe(
			'orthanc.timeout',
		);
		const down = failing(new TypeError('connect ECONNREFUSED'));
		expect(await codeOf(down.lookup('1.2.3'))).toBe('orthanc.unreachable');
		expect(await codeOf(down.postInstance(new Uint8Array(1)))).toBe(
			'orthanc.unreachable',
		);
	});

	it('types a lookup body that is not JSON or breaks off', async () => {
		const broken = new ReadableStream<Uint8Array>({
			start: (controller) => controller.error(new TypeError('socket closed')),
		});
		for (const body of ['<html>', broken]) {
			const orthanc = client(() => new Response(body));
			expect(await codeOf(orthanc.lookup('1.2.3'))).toBe(
				'orthanc.bad-response',
			);
		}
	});

	it('never carries Orthanc text or credentials in an error message', async () => {
		const orthanc = client(
			() => new Response('secret detail', { status: 500 }),
		);
		try {
			await orthanc.getJson('/system');
		} catch (error) {
			expect((error as Error).message).not.toContain('secret detail');
			expect((error as Error).message).not.toContain('pw');
		}
	});
});
