import { clavix } from '@softistx/alxia-clavix';
import { acceptedIssuer } from './auth';

/**
 * A Clavix issuer on a fake, for specs: a local JWKS server and machine tokens
 * signed with its key.
 */
export const TEST_AUDIENCE = 'https://dicom.example';

export interface TestIssuer {
	readonly issuer: string;
	readonly verifier: ReturnType<typeof clavix>;
	token(claims?: Record<string, unknown>): Promise<string>;
	stop(): void;
}

const b64url = (input: ArrayBuffer | string) =>
	Buffer.from(
		typeof input === 'string'
			? new TextEncoder().encode(input)
			: new Uint8Array(input),
	).toString('base64url');

export async function startTestIssuer(): Promise<TestIssuer> {
	const keys = (await crypto.subtle.generateKey(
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
	let issuer = '';
	const server = Bun.serve({
		port: 0,
		hostname: '127.0.0.1',
		fetch(request) {
			const path = new URL(request.url).pathname;
			if (path === '/.well-known/jwks.json')
				return Response.json({ keys: [jwk] });
			if (path === '/.well-known/openid-configuration') {
				return Response.json({
					issuer,
					// biome-ignore lint/style/useNamingConvention: an OpenID discovery field
					jwks_uri: `${issuer}/.well-known/jwks.json`,
				});
			}
			return new Response('not found', { status: 404 });
		},
	});
	issuer = `http://127.0.0.1:${server.port}`;
	return {
		issuer,
		verifier: clavix({
			issuers: acceptedIssuer(issuer),
			audience: TEST_AUDIENCE,
		}),
		async token(claims = {}) {
			const now = Math.floor(Date.now() / 1000);
			const payload = {
				iss: issuer,
				aud: TEST_AUDIENCE,
				sub: 'client-1',
				// biome-ignore lint/style/useNamingConvention: a JWT claim
				client_id: 'client-1',
				scope: 'dicom:worklist',
				iat: now,
				exp: now + 300,
				jti: crypto.randomUUID(),
				...claims,
			};
			const signing = `${b64url(JSON.stringify({ alg: 'ES256', typ: 'at+jwt', kid: 'k1' }))}.${b64url(JSON.stringify(payload))}`;
			const signature = await crypto.subtle.sign(
				{ name: 'ECDSA', hash: 'SHA-256' },
				keys.privateKey,
				new TextEncoder().encode(signing),
			);
			return `${signing}.${b64url(signature)}`;
		},
		stop: () => server.stop(true),
	};
}
