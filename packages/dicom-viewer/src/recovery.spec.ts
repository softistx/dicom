import { afterEach, describe, expect, test } from 'bun:test';
import { createRecovery } from './recovery';
import { createTicketSession } from './ticket';

const realFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = realFetch;
});

/** A relay that refuses `stale` with a 401 and accepts every other ticket. */
function relay(stale: string, status = 200): void {
	globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
		const ticket = new Headers(init?.headers).get('X-Dicom-Ticket');
		return new Response('x', { status: ticket === stale ? 401 : status });
	}) as unknown as typeof fetch;
}

function setup(rejected = 'old') {
	let count = 0;
	const session = createTicketSession(async () => ({
		ticket: count++ === 0 ? 'old' : `new${count}`,
	}));
	const reloads: number[] = [];
	const failures: unknown[] = [];
	const recover = createRecovery({
		session,
		reload: async () => {
			reloads.push(session.generation);
		},
		fail: (error) => failures.push(error),
	});
	relay(rejected);
	return { session, reloads, failures, recover };
}

const signal = () => new AbortController().signal;
const frame = 'wadors:/dicomweb/studies/1/series/2/instances/3/frames/1';

describe('recovery after a 401', () => {
	test('reloads the stack once when the ticket was renewed', async () => {
		const { session, reloads, failures, recover } = setup();
		await session.current();
		await recover(new Error('401'), frame, signal());
		expect(session.generation).toBe(2);
		expect(reloads).toEqual([2]);
		expect(failures).toEqual([]);
	});

	test('a second failure in the same generation is a decode error, not a reload loop', async () => {
		const { reloads, failures, recover } = setup();
		await recover(new Error('401'), frame, signal());
		await recover(new Error('bad data'), frame, signal());
		expect(reloads.length).toBe(1);
		expect(failures).toEqual([{ code: 'decode', message: 'Error: bad data' }]);
	});

	test('a late 401 of a request sent with the old ticket is ignored after the reload', async () => {
		const { reloads, failures, recover } = setup();
		await recover(new Error('401'), frame, signal());
		await recover(
			new Error("Couldn't retrieve /frames/1 got status 401"),
			frame,
			signal(),
		);
		expect(reloads.length).toBe(1);
		expect(failures).toEqual([]);
	});

	test('a refused relay is reported with its status and no reload', async () => {
		const { reloads, failures, recover } = setup('none');
		relay('none', 403);
		await recover(new Error('x'), frame, signal());
		expect(reloads).toEqual([]);
		expect(failures.length).toBe(1);
		expect(
			(failures[0] as { viewerError: { code: string } }).viewerError.code,
		).toBe('forbidden');
	});

	test('an aborted probe stays silent', async () => {
		const { failures, recover } = setup();
		const abort = new AbortController();
		globalThis.fetch = (async () => {
			abort.abort();
			throw new Error('aborted');
		}) as unknown as typeof fetch;
		await recover(new Error('x'), frame, abort.signal);
		expect(failures).toEqual([]);
	});
});
