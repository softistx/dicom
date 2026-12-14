import { describe, expect, it } from 'bun:test';
import { createDicomClient, DicomError } from './tickets';

const input = {
	organizationId: 'org-1',
	scope: 'view' as const,
	studyInstanceUids: ['1.2.3'],
	subject: { kind: 'staff' as const, id: 'u-1' },
};

function client(handler: (request: Request) => Response) {
	const seen: Request[] = [];
	const fake = (async (url: string | URL | Request, init?: RequestInit) => {
		const request = new Request(url, init);
		seen.push(request);
		return handler(request);
	}) as typeof fetch;
	return {
		seen,
		api: createDicomClient({
			baseUrl: 'https://dicom.example/',
			token: () => 'machine-token',
			fetch: fake,
		}),
	};
}

describe('createTicket', () => {
	it('posts the request with the machine token and returns the ticket', async () => {
		const { api, seen } = client(() =>
			Response.json(
				{
					ticketId: 'tkt_1',
					ticket: 'tkt_1.s',
					expiresAt: '2026-12-14T00:00:00Z',
				},
				{ status: 201 },
			),
		);
		expect(await api.createTicket(input)).toEqual({
			ticketId: 'tkt_1',
			ticket: 'tkt_1.s',
			expiresAt: '2026-12-14T00:00:00Z',
		});
		expect(seen[0]?.url).toBe('https://dicom.example/v1/tickets');
		expect(seen[0]?.method).toBe('POST');
		expect(seen[0]?.headers.get('authorization')).toBe('Bearer machine-token');
		expect(await seen[0]?.json()).toEqual(input);
	});

	it('refuses a bad request before sending it', async () => {
		const { api, seen } = client(() => new Response(null, { status: 500 }));
		for (const bad of [
			{ ...input, studyInstanceUids: [] },
			{ ...input, studyInstanceUids: Array(11).fill('1.2') },
			{ ...input, studyInstanceUids: ['x'] },
		])
			await expect(api.createTicket(bad)).rejects.toMatchObject({
				code: 'ticket.request',
			});
		expect(
			api.createTicket({ ...input, ttlSeconds: 901 }),
		).rejects.toMatchObject({ code: 'ticket.ttl' });
		await Promise.resolve();
		expect(seen).toHaveLength(0);
	});

	it('raises the error code of the server', async () => {
		const { api } = client(() =>
			Response.json(
				{ code: 'ticket.ttl', message: 'too long' },
				{ status: 400 },
			),
		);
		const error = await api.createTicket(input).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(DicomError);
		expect(error).toMatchObject({ code: 'ticket.ttl', status: 400 });
	});
});

describe('revokeTicket', () => {
	it('deletes the ticket by id', async () => {
		const { api, seen } = client(() => new Response(null, { status: 204 }));
		await api.revokeTicket('tkt_a/b');
		expect(seen[0]?.method).toBe('DELETE');
		expect(seen[0]?.url).toBe('https://dicom.example/v1/tickets/tkt_a%2Fb');
	});

	it('falls back to an http code when the body is not JSON', async () => {
		const { api } = client(() => new Response('bad gateway', { status: 502 }));
		await expect(api.revokeTicket('t')).rejects.toMatchObject({
			code: 'http.502',
			status: 502,
		});
	});
});
