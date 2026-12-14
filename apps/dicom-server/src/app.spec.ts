import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { clavix } from '@softistx/alxia-clavix';
import { createApp } from './app';
import { acceptedIssuer, machineScope, SCOPES } from './auth';
import { createMetrics } from './metrics';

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
	const app = createApp({ verifier, metrics, checks, healthTimeoutMs: 200 });
	return { app, metrics };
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
