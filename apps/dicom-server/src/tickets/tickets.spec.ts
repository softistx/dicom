import { describe, expect, it } from 'bun:test';
import { memoryStore } from './testing';
import {
	createTicketService,
	DEFAULT_TTL_SECONDS,
	type TicketRequest,
} from './tickets';

const A = '1.2.3.4';
const B = '1.2.3.5';
const request: TicketRequest = {
	organizationId: 'org-1',
	scope: 'view',
	studyInstanceUids: [A],
	subject: { kind: 'patient', id: 'p-1' },
};

function build() {
	let time = 1_000_000;
	const store = memoryStore();
	const service = createTicketService({ store, now: () => time });
	return {
		service,
		store,
		advance: (seconds: number) => {
			time += seconds * 1000;
		},
	};
}

describe('ticket service', () => {
	it('issues an opaque ticket that lasts 300 s by default', async () => {
		const { service, store } = build();
		const issued = await service.issue(request);
		const record = store.records.get(issued.ticketId);
		expect(record?.expiresAt).toBe(1_000_000 + DEFAULT_TTL_SECONDS * 1000);
		// The secret is never stored.
		expect(JSON.stringify(record)).not.toContain(issued.ticket.split('.')[1]);
		expect(
			await service.verify(issued.ticket, { studyInstanceUid: A }),
		).toMatchObject({ ok: true });
	});

	it('honours ttlSeconds and expires the ticket', async () => {
		const { service, advance } = build();
		const { ticket } = await service.issue({ ...request, ttlSeconds: 60 });
		advance(59);
		expect((await service.verify(ticket)).ok).toBe(true);
		advance(1);
		expect(await service.verify(ticket)).toMatchObject({
			ok: false,
			code: 'ticket.expired',
			status: 401,
		});
	});

	it('refuses a revoked ticket, and an unknown, malformed or forged one', async () => {
		const { service } = build();
		const { ticket, ticketId } = await service.issue(request);
		await service.revoke(ticketId);
		expect(await service.verify(ticket)).toMatchObject({
			code: 'ticket.revoked',
		});
		const other = await service.issue(request);
		for (const bad of [
			'',
			'nodot',
			'.secret',
			'tkt_unknown.secret',
			`${other.ticketId}.forged`,
		])
			expect(await service.verify(bad)).toMatchObject({
				ok: false,
				code: 'ticket.invalid',
				status: 401,
			});
		// Revoking an unknown ticket is not an error.
		await service.revoke('tkt_unknown');
	});

	it('holds a ticket to its studies and its exact scope', async () => {
		const { service } = build();
		const { ticket } = await service.issue({
			...request,
			studyInstanceUids: [A, A],
		});
		expect(await service.verify(ticket, { studyInstanceUid: B })).toMatchObject(
			{
				ok: false,
				code: 'ticket.scope',
				status: 403,
			},
		);
		expect(await service.verify(ticket, { scope: 'download' })).toMatchObject({
			code: 'ticket.scope',
		});
		expect(await service.verify(ticket, { scope: 'view' })).toMatchObject({
			ok: true,
		});
	});

	it('keeps a revoked ticket revoked until it would have expired', async () => {
		const { service, advance } = build();
		const { ticket, ticketId } = await service.issue(request);
		await service.revoke(ticketId);
		advance(DEFAULT_TTL_SECONDS + 1);
		// Still revoked, not "expired": the record was kept, flagged.
		expect(await service.verify(ticket)).toMatchObject({
			code: 'ticket.revoked',
		});
	});
});
