import { describe, expect, it } from 'bun:test';
import { fakeClavix } from './app-harness';
import { machineScope, SCOPES } from './auth';

const { token, verifier, build } = fakeClavix();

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
		const { alxia } = await import('@softistx/alxia');
		const app = alxia()
			.use(verifier().bearer())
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
