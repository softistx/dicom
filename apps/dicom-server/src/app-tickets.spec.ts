import { describe, expect, it } from 'bun:test';
import { fakeClavix } from './app-harness';
import { SCOPES } from './auth';

const { token, build } = fakeClavix();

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
