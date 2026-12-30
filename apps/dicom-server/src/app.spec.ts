import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { clavix } from '@softistx/alxia-clavix';
import { createApp } from './app';
import { acceptedIssuer, machineScope, SCOPES } from './auth';
import { createMetrics } from './metrics';
import { memoryStore } from './tickets/testing';
import { createTicketService } from './tickets/tickets';
import { createWorklistStore } from './worklist';

// A Clavix issuer on a fake: a local JWKS server and tokens signed with its key.
const AUDIENCE = 'https://dicom.example';
let keys: CryptoKeyPair;
let jwks: ReturnType<typeof Bun.serve>;
let issuer: string;

function b64url(input: ArrayBuffer | string): string {
	const bytes =
		typeof input === 'string'
			? new TextEncoder().encode(input)
			: new Uint8Array(input);
	return Buffer.from(bytes).toString('base64url');
}

async function token(claims: Record<string, unknown> = {}): Promise<string> {
	const now = Math.floor(Date.now() / 1000);
	const header = { alg: 'ES256', typ: 'at+jwt', kid: 'k1' };
	const payload = {
		iss: issuer,
		aud: AUDIENCE,
		sub: 'client-1',
		client_id: 'client-1',
		scope: 'dicom:tickets dicom:worklist',
		iat: now,
		exp: now + 300,
		jti: crypto.randomUUID(),
		...claims,
	};
	const signing = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
	const signature = await crypto.subtle.sign(
		{ name: 'ECDSA', hash: 'SHA-256' },
		keys.privateKey,
		new TextEncoder().encode(signing),
	);
	return `${signing}.${b64url(signature)}`;
}

beforeAll(async () => {
	keys = (await crypto.subtle.generateKey(
		{ name: 'ECDSA', namedCurve: 'P-256' },
		true,
		['sign', 'verify'],
	)) as CryptoKeyPair;
	const jwk = {
		...(await crypto.subtle.exportKey('jwk', keys.publicKey)),
		kid: 'k1',
		alg: 'ES256',
		use: 'sig',
	};
	jwks = Bun.serve({
		port: 0,
		hostname: '127.0.0.1',
		fetch(request) {
			const path = new URL(request.url).pathname;
			if (path === '/.well-known/jwks.json')
				return Response.json({ keys: [jwk] });
			if (path === '/.well-known/openid-configuration') {
				return Response.json({
					issuer,
					jwks_uri: `${issuer}/.well-known/jwks.json`,
				});
			}
			return new Response('not found', { status: 404 });
		},
	});
	issuer = `http://127.0.0.1:${jwks.port}`;
});

afterAll(() => jwks.stop(true));

function build(checks: Record<string, () => Promise<unknown> | unknown>) {
	const verifier = clavix({
		issuers: acceptedIssuer(issuer),
		audience: AUDIENCE,
	});
	const metrics = createMetrics();
	const tickets = createTicketService({ store: memoryStore() });
	const app = createApp({
		verifier,
		metrics,
		tickets,
		checks,
		healthTimeoutMs: 200,
		worklist: createWorklistStore({
			directory: '/nonexistent',
			uidRoot: '2.25',
		}),
	});
	return { app, metrics, tickets };
}

const up = () => true;
const down = () => {
	throw new Error('connection refused to 10.0.0.5');
};

describe('/health', () => {
	it('reports each dependency and answers 200 when all are up', async () => {
		const { app } = build({ orthanc: up, redis: up, s3: up });
		const response = await app.request('/health');
		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			status: string;
			checks: Record<string, { status: string }>;
		};
		expect(body.status).toBe('ok');
		expect(Object.keys(body.checks).sort()).toEqual(['orthanc', 'redis', 's3']);
	});

	it('answers 503 and names the dependency that is down, without its error text', async () => {
		const { app } = build({ orthanc: up, redis: down, s3: up });
		const response = await app.request('/health');
		expect(response.status).toBe(503);
		const text = await response.text();
		const body = JSON.parse(text) as {
			checks: Record<string, { status: string }>;
		};
		expect(body.checks['redis']?.status).toBe('down');
		expect(body.checks['orthanc']?.status).toBe('ok');
		expect(text).not.toContain('10.0.0.5');
	});

	it('answers 503 for a dependency that returns false or hangs', async () => {
		const { app } = build({
			orthanc: () => false,
			redis: () => new Promise(() => {}),
			s3: up,
		});
		const response = await app.request('/health');
		expect(response.status).toBe(503);
		const body = (await response.json()) as {
			checks: Record<string, { status: string; reason?: string }>;
		};
		expect(body.checks['orthanc']?.status).toBe('down');
		expect(body.checks['redis']?.reason).toBe('timeout');
	});

	it('keeps liveness up while a dependency is down', async () => {
		const { app } = build({ orthanc: down });
		expect((await app.request('/live')).status).toBe(200);
	});
});

describe('/metrics', () => {
	it('exposes request counters and one gauge per dependency', async () => {
		const { app } = build({ orthanc: up, redis: down });
		await app.request('/health');
		const text = await (await app.request('/metrics')).text();
		expect(text).toContain('dicom_dependency_up{dependency="orthanc"} 1');
		expect(text).toContain('dicom_dependency_up{dependency="redis"} 0');
		expect(text).toContain(
			'dicom_http_requests_total{method="GET",route="/health",status="5xx"} 1',
		);
	});
});

describe('machine routes', () => {
	it('refuses a missing token', async () => {
		const { app } = build({});
		const response = await app.request('/v1/machine/self');
		expect(response.status).toBe(401);
	});

	it('refuses a token of the wrong audience', async () => {
		const { app } = build({});
		const wrong = await token({ aud: 'https://another-api.example' });
		const response = await app.request('/v1/machine/self', {
			headers: { authorization: `Bearer ${wrong}` },
		});
		expect(response.status).toBe(401);
		expect(((await response.json()) as { reason: string }).reason).toBe(
			'audience',
		);
	});

	it('refuses a token of another issuer', async () => {
		const { app } = build({});
		const other = await token({ iss: 'http://127.0.0.1:1' });
		const response = await app.request('/v1/machine/self', {
			headers: { authorization: `Bearer ${other}` },
		});
		expect(response.status).toBe(401);
	});

	it('refuses an expired token and a forged signature', async () => {
		const { app } = build({});
		const expired = await token({ exp: Math.floor(Date.now() / 1000) - 3600 });
		expect(
			(
				await app.request('/v1/machine/self', {
					headers: { authorization: `Bearer ${expired}` },
				})
			).status,
		).toBe(401);
		const good = await token();
		const forged = `${good.slice(0, -4)}AAAA`;
		expect(
			(
				await app.request('/v1/machine/self', {
					headers: { authorization: `Bearer ${forged}` },
				})
			).status,
		).toBe(401);
	});

	it("refuses a person's token (not a client_credentials one)", async () => {
		const { app } = build({});
		const person = await token({ sub: 'user-9' });
		const response = await app.request('/v1/machine/self', {
			headers: { authorization: `Bearer ${person}` },
		});
		expect(response.status).toBe(403);
		expect(((await response.json()) as { reason: string }).reason).toBe(
			'not_machine',
		);
	});

	it('accepts a machine token of the right audience', async () => {
		const { app } = build({});
		const good = await token();
		const response = await app.request('/v1/machine/self', {
			headers: { authorization: `Bearer ${good}` },
		});
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			clientId: 'client-1',
			scopes: ['dicom:tickets', 'dicom:worklist'],
		});
	});

	it('tells a machine token with no scope who it is, and nothing more', async () => {
		const { app } = build({});
		const headers = { authorization: `Bearer ${await token({ scope: '' })}` };
		const response = await app.request('/v1/machine/self', { headers });
		expect(response.status).toBe(200);
		const body = (await response.json()) as Record<string, unknown>;
		expect(Object.keys(body).sort()).toEqual(['clientId', 'scopes', 'tenant']);
		expect(body['scopes']).toEqual([]);
		// The same token opens no scoped route.
		const refused = await app.request('/v1/worklist/A1', {
			method: 'PUT',
			headers,
		});
		expect(refused.status).toBe(403);
		expect(((await refused.json()) as { scope: string }).scope).toBe(
			SCOPES.worklist,
		);
	});
});

describe('required scopes', () => {
	it('names the three scopes of the contract', () => {
		expect(SCOPES).toEqual({
			tickets: 'dicom:tickets',
			worklist: 'dicom:worklist',
			import: 'dicom:import',
		});
	});

	it('refuses a token that lacks the route scope with a 403 and the scope', async () => {
		const verifier = clavix({
			issuers: acceptedIssuer(issuer),
			audience: AUDIENCE,
		});
		const { alxia } = await import('@softistx/alxia');
		const app = alxia()
			.use(verifier.bearer())
			.post('/v1/tickets', machineScope(SCOPES.tickets), ({ reply }) =>
				reply(200, { ok: true }),
			)
			.put('/v1/worklist/:id', machineScope(SCOPES.worklist), ({ reply }) =>
				reply(200, { ok: true }),
			);
		const onlyTickets = await token({ scope: SCOPES.tickets });
		const headers = { authorization: `Bearer ${onlyTickets}` };
		expect(
			(await app.request('/v1/tickets', { method: 'POST', headers })).status,
		).toBe(200);
		const refused = await app.request('/v1/worklist/A1', {
			method: 'PUT',
			headers,
		});
		expect(refused.status).toBe(403);
		expect(((await refused.json()) as { scope: string }).scope).toBe(
			'dicom:worklist',
		);
	});
});

describe('tickets routes', () => {
	const STUDY_A = '1.2.826.0.1.3680043.1';
	const STUDY_B = '1.2.826.0.1.3680043.2';
	const request = {
		organizationId: 'org-1',
		scope: 'view',
		studyInstanceUids: [STUDY_A],
		subject: { kind: 'staff', id: 'u-1' },
	};

	async function call(
		app: ReturnType<typeof build>['app'],
		method: string,
		path: string,
		scope: string | null,
		body?: unknown,
	) {
		const headers: Record<string, string> = {
			'content-type': 'application/json',
		};
		if (scope !== null)
			headers['authorization'] = `Bearer ${await token({ scope })}`;
		return app.request(path, {
			method,
			headers,
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
	}

	it('refuses POST and DELETE without a token and without the tickets scope', async () => {
		const { app } = build({});
		expect((await call(app, 'POST', '/v1/tickets', null, request)).status).toBe(
			401,
		);
		const noScope = await call(
			app,
			'POST',
			'/v1/tickets',
			SCOPES.worklist,
			request,
		);
		expect(noScope.status).toBe(403);
		expect(((await noScope.json()) as { scope: string }).scope).toBe(
			SCOPES.tickets,
		);
		const noScopeDelete = await call(
			app,
			'DELETE',
			'/v1/tickets/tkt_x',
			SCOPES.import,
		);
		expect(noScopeDelete.status).toBe(403);
	});

	it('issues a ticket and revokes it', async () => {
		const { app, tickets } = build({});
		const created = await call(
			app,
			'POST',
			'/v1/tickets',
			SCOPES.tickets,
			request,
		);
		expect(created.status).toBe(201);
		const body = (await created.json()) as {
			ticketId: string;
			ticket: string;
			expiresAt: string;
		};
		expect(body.ticket.startsWith(`${body.ticketId}.`)).toBe(true);
		expect(Number.isNaN(Date.parse(body.expiresAt))).toBe(false);
		expect((await tickets.verify(body.ticket)).ok).toBe(true);

		const revoked = await call(
			app,
			'DELETE',
			`/v1/tickets/${body.ticketId}`,
			SCOPES.tickets,
		);
		expect(revoked.status).toBe(204);
		const after = await tickets.verify(body.ticket);
		expect(after).toMatchObject({ ok: false, code: 'ticket.revoked' });
		// Idempotent.
		expect(
			(
				await call(
					app,
					'DELETE',
					`/v1/tickets/${body.ticketId}`,
					SCOPES.tickets,
				)
			).status,
		).toBe(204);
	});

	it('refuses a lifetime above the maximum and malformed requests', async () => {
		const { app } = build({});
		const long = await call(app, 'POST', '/v1/tickets', SCOPES.tickets, {
			...request,
			ttlSeconds: 901,
		});
		expect(long.status).toBe(400);
		expect(((await long.json()) as { code: string }).code).toBe('ticket.ttl');
		for (const bad of [
			{ ...request, studyInstanceUids: [] },
			{ ...request, studyInstanceUids: Array(11).fill(STUDY_A) },
			{ ...request, studyInstanceUids: ['not-a-uid'] },
			{ ...request, scope: 'write' },
			{ ...request, organizationId: '' },
		]) {
			const response = await call(
				app,
				'POST',
				'/v1/tickets',
				SCOPES.tickets,
				bad,
			);
			expect(response.status).toBe(400);
			expect(((await response.json()) as { code: string }).code).toBe(
				'ticket.request',
			);
		}
		const notJson = await app.request('/v1/tickets', {
			method: 'POST',
			headers: {
				authorization: `Bearer ${await token({ scope: SCOPES.tickets })}`,
			},
			body: 'nope',
		});
		expect(notJson.status).toBe(400);
	});

	it('refuses a ticket for study A on study B', async () => {
		const { app, tickets } = build({});
		const created = await call(app, 'POST', '/v1/tickets', SCOPES.tickets, {
			...request,
			studyInstanceUids: [STUDY_A],
		});
		const { ticket } = (await created.json()) as { ticket: string };
		expect(
			await tickets.verify(ticket, { studyInstanceUid: STUDY_A }),
		).toMatchObject({ ok: true });
		expect(
			await tickets.verify(ticket, { studyInstanceUid: STUDY_B }),
		).toMatchObject({ ok: false, code: 'ticket.scope', status: 403 });
	});
});

describe('/v1/dicomweb', () => {
	const STUDY_A = '1.2.826.0.1.3680043.1';
	const STUDY_B = '1.2.826.0.1.3680043.2';
	const metadata = `/v1/dicomweb/studies/${STUDY_A}/metadata`;

	it('is not mounted unless wired: the path falls to the machine guard', async () => {
		const { app } = build({});
		const response = await app.request(metadata);
		expect(response.status).toBe(401);
		expect(response.headers.get('www-authenticate')).toBe('Bearer');
	});

	it('is a ticket route outside the machine guard when wired', async () => {
		const verifier = clavix({
			issuers: acceptedIssuer(issuer),
			audience: AUDIENCE,
		});
		const tickets = createTicketService({ store: memoryStore() });
		const seen: string[] = [];
		const app = createApp({
			verifier,
			metrics: createMetrics(),
			tickets,
			checks: {},
			healthTimeoutMs: 200,
			worklist: createWorklistStore({
				directory: '/nonexistent',
				uidRoot: '2.25',
			}),
			dicomweb: {
				orthanc: {
					stream: async (path) => {
						seen.push(path);
						return new Response('[]', {
							status: 200,
							headers: { 'content-type': 'application/dicom+json' },
						});
					},
					lookup: async () => [],
				},
			},
		});
		const { ticket } = await tickets.issue({
			organizationId: 'org-1',
			scope: 'view',
			studyInstanceUids: [STUDY_A],
			subject: { kind: 'patient', id: 'p-1' },
		});
		const ok = await app.request(metadata, {
			headers: { authorization: `DicomTicket ${ticket}` },
		});
		expect(ok.status).toBe(200);
		const noTicket = await app.request(metadata);
		expect(noTicket.status).toBe(401);
		expect(noTicket.headers.get('www-authenticate')).toBe('DicomTicket');
		expect(seen).toEqual([`/dicom-web/studies/${STUDY_A}/metadata`]);
		const other = await app.request(
			`/v1/dicomweb/studies/${STUDY_B}/metadata`,
			{ headers: { authorization: `DicomTicket ${ticket}` } },
		);
		expect(other.status).toBe(403);
	});
});
