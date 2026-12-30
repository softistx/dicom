import { afterAll, beforeAll } from 'bun:test';
import { type ClavixVerifier, clavix } from '@softistx/alxia-clavix';
import { createApp } from './app';
import { acceptedIssuer } from './auth';
import { createMetrics } from './metrics';
import { memoryStore } from './tickets/testing';
import { createTicketService } from './tickets/tickets';
import { createWorklistStore } from './worklist';

const AUDIENCE = 'https://dicom.example';

function b64url(input: ArrayBuffer | string): string {
	const bytes =
		typeof input === 'string'
			? new TextEncoder().encode(input)
			: new Uint8Array(input);
	return Buffer.from(bytes).toString('base64url');
}

export const up = () => true;
export const down = () => {
	throw new Error('connection refused to 10.0.0.5');
};

type Checks = Record<string, () => Promise<unknown> | unknown>;

function buildApp(verifier: ClavixVerifier, checks: Checks) {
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

/**
 * A Clavix issuer on a fake: a local JWKS server and tokens signed with its
 * key, running for the spec file that calls this.
 */
export function fakeClavix() {
	let keys: CryptoKeyPair;
	let jwks: ReturnType<typeof Bun.serve>;
	let issuer: string;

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

	const verifier = () =>
		clavix({ issuers: acceptedIssuer(issuer), audience: AUDIENCE });

	const build = (checks: Checks) => buildApp(verifier(), checks);

	return { token, verifier, build };
}
