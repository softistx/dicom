import type { TicketGetter, TicketRequest, TicketValue } from './types';

export const TICKET_HEADER = 'X-Dicom-Ticket';

/** Renew this long before a known expiry, so a request never leaves with a dying ticket. */
const RENEW_MARGIN_MS = 15_000;

export interface TicketSession {
	/** Monotonic: changes each time a new ticket replaces the held one. */
	readonly generation: number;
	/** The ticket to send, fetching or renewing it first when needed. */
	current(): Promise<string>;
	/** Replaces `stale` unless another caller already did; one getter call at a time. */
	renew(stale: string): Promise<string>;
	/** `fetch` with the ticket header; on a 401 renews once and retries once. */
	fetch(input: string, init?: RequestInit): Promise<Response>;
}

function parse(value: TicketValue): {
	ticket: string;
	expiresAt: number | null;
} {
	if (typeof value === 'string') return { ticket: value, expiresAt: null };
	const at = value.expiresAt;
	const expiresAt = at === undefined ? null : new Date(at).getTime() || null;
	return { ticket: value.ticket, expiresAt };
}

export function createTicketSession(
	getTicket: TicketGetter,
	now: () => number = Date.now,
): TicketSession {
	let held: { ticket: string; expiresAt: number | null } | null = null;
	let inFlight: Promise<string> | null = null;
	let generation = 0;

	function acquire(request: TicketRequest): Promise<string> {
		inFlight ??= getTicket(request)
			.then((value) => {
				held = parse(value);
				generation += 1;
				return held.ticket;
			})
			.finally(() => {
				inFlight = null;
			});
		return inFlight;
	}

	const session: TicketSession = {
		get generation() {
			return generation;
		},
		current() {
			if (inFlight) return inFlight;
			if (!held) return acquire({ reason: 'initial' });
			if (
				held.expiresAt !== null &&
				held.expiresAt - RENEW_MARGIN_MS <= now()
			) {
				return acquire({ reason: 'expiring', previous: held.ticket });
			}
			return Promise.resolve(held.ticket);
		},
		renew(stale) {
			if (inFlight) return inFlight;
			if (held && held.ticket !== stale) return Promise.resolve(held.ticket);
			return acquire(
				held
					? { reason: 'rejected', previous: held.ticket }
					: { reason: 'initial' },
			);
		},
		async fetch(input, init = {}) {
			const send = (ticket: string) => {
				const headers = new Headers(init.headers);
				headers.set(TICKET_HEADER, ticket);
				return fetch(input, { ...init, headers });
			};
			const ticket = await session.current();
			const first = await send(ticket);
			if (first.status !== 401) return first;
			const fresh = await session.renew(ticket);
			return send(fresh);
		},
	};
	return session;
}
