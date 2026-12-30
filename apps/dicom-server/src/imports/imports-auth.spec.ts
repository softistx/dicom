import { describe, expect, it } from 'bun:test';
import { createApp } from '../app';
import { SCOPES } from '../auth';
import { createMetrics } from '../metrics';
import { memoryStore } from '../tickets/testing';
import { createTicketService } from '../tickets/tickets';
import { createWorklistStore } from '../worklist';
import {
	call,
	create,
	setup,
	testIssuer,
	twoStudies,
	upload,
	useImportHarness,
} from './harness';

useImportHarness();

describe('authentication', () => {
	it('needs the dicom:import scope on every management route', async () => {
		const h = setup();
		const wrong = await call(h, '/v1/imports', {
			method: 'POST',
			scope: SCOPES.worklist,
			body: JSON.stringify({ organizationId: 'o', subject: 's' }),
			headers: { 'content-type': 'application/json' },
		});
		expect(wrong.status).toBe(403);
		const none = await h.app.request('http://dicom-server/v1/imports/x', {
			method: 'GET',
		});
		expect(none.status).toBe(401);
	});

	it('answers one 401 for a wrong ticket, a missing import and another import ticket', async () => {
		const h = setup();
		const one = await create(h);
		const two = await create(h);
		const bad = await upload(h, one, twoStudies(), `${one.importId}.nope`);
		const other = await upload(h, one, twoStudies(), two.uploadTicket);
		const missing = await h.app.request(
			'http://dicom-server/v1/imports/00000000-0000-0000-0000-000000000000/content',
			{
				method: 'PUT',
				headers: { authorization: 'ImportTicket x.y' },
				body: twoStudies() as BodyInit,
			},
		);
		expect(bad.status).toBe(401);
		expect(other.status).toBe(401);
		expect(missing.status).toBe(401);
		expect(await bad.text()).toBe(await missing.text());
		expect(bad.headers.get('www-authenticate')).toBe('ImportTicket');
	});

	it('refuses an expired ticket and a second upload', async () => {
		const h = setup();
		const created = await create(h);
		h.advance(601_000);
		expect((await upload(h, created, twoStudies())).status).toBe(401);
		const fresh = await create(h);
		expect((await upload(h, fresh, twoStudies())).status).toBe(200);
		expect((await upload(h, fresh, twoStudies())).status).toBe(409);
	});

	it('does not take a management bearer token on the content route', async () => {
		const h = setup();
		const created = await create(h);
		const response = await h.app.request(
			`http://dicom-server/v1/imports/${created.importId}/content`,
			{
				method: 'PUT',
				headers: {
					authorization: `Bearer ${await testIssuer().token({ scope: SCOPES.import })}`,
				},
				body: twoStudies() as BodyInit,
			},
		);
		expect(response.status).toBe(401);
	});
});

describe('when imports are not configured', () => {
	it('answers 503 import.unavailable', async () => {
		const app = createApp({
			tickets: createTicketService({ store: memoryStore() }),
			verifier: testIssuer().verifier,
			metrics: createMetrics(),
			checks: {},
			healthTimeoutMs: 200,
			worklist: createWorklistStore({
				directory: '/nonexistent',
				uidRoot: '2.25',
			}),
		});
		const response = await app.request('http://dicom-server/v1/imports', {
			method: 'POST',
			headers: {
				authorization: `Bearer ${await testIssuer().token({ scope: SCOPES.import })}`,
				'content-type': 'application/json',
			},
			body: JSON.stringify({ organizationId: 'o', subject: 's' }),
		});
		expect(response.status).toBe(503);
	});
});
