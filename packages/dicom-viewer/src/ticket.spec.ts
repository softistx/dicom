import { describe, expect, test } from 'bun:test';
import { createTicketSession, TICKET_HEADER } from './ticket';

function makeFetch(rejectTickets: string[]) {
	const seen: string[] = [];
	const fetcher = async (_input: unknown, init?: RequestInit) => {
		const ticket = new Headers(init?.headers).get(TICKET_HEADER) ?? '';
		seen.push(ticket);
		return new Response('x', {
			status: rejectTickets.includes(ticket) ? 401 : 200,
		});
	};
	return { seen, fetcher: fetcher as unknown as typeof fetch };
}

describe('ticket session', () => {
	test('shares one getter call between concurrent requests', async () => {
		let calls = 0;
		const session = createTicketSession(async () => {
			calls += 1;
			return { ticket: `t${calls}` };
		});
		await Promise.all([
			session.current(),
			session.current(),
			session.current(),
		]);
		expect(calls).toBe(1);
	});

	test('renews once on a 401 and retries with the new ticket', async () => {
		let calls = 0;
		const reasons: string[] = [];
		const session = createTicketSession(async (request) => {
			reasons.push(request.reason);
			calls += 1;
			return { ticket: `t${calls}` };
		});
		const { seen, fetcher } = makeFetch(['t1']);
		const original = globalThis.fetch;
		globalThis.fetch = fetcher;
		try {
			const response = await session.fetch('https://x/y');
			expect(response.status).toBe(200);
		} finally {
			globalThis.fetch = original;
		}
		expect(seen).toEqual(['t1', 't2']);
		expect(reasons).toEqual(['initial', 'rejected']);
		expect(session.generation).toBeGreaterThan(0);
	});

	test('gives up after one retry when the new ticket is refused too', async () => {
		let calls = 0;
		const session = createTicketSession(async () => ({
			ticket: `t${++calls}`,
		}));
		const { seen, fetcher } = makeFetch(['t1', 't2', 't3']);
		const original = globalThis.fetch;
		globalThis.fetch = fetcher;
		try {
			const response = await session.fetch('https://x/y');
			expect(response.status).toBe(401);
		} finally {
			globalThis.fetch = original;
		}
		expect(seen.length).toBe(2);
	});
});
