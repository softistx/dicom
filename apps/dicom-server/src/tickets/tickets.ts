import { timingSafeEqual } from 'node:crypto';
import { bindCache, defineCache } from '@softistx/redis';
import type { RedisClient } from 'bun';
import { z } from 'zod';

/**
 * Tickets (docs/contract.md, "Tickets"): opaque, bound to one to ten studies,
 * a scope, a subject and an organization, short-lived and revocable.
 *
 * A ticket is `<ticketId>.<secret>`. Redis holds only the id and a hash of the
 * secret, so a Redis dump alone cannot be replayed. The id is public: it names
 * the ticket in audit lines and in `DELETE /v1/tickets/{ticketId}`.
 */

export const DEFAULT_TTL_SECONDS = 300;
export const MAX_TTL_SECONDS = 900;
export const MAX_STUDIES = 10;
/** An expired or revoked ticket stays in Redis this long, to answer `ticket.expired` / `ticket.revoked` rather than `ticket.invalid`. */
const GRACE_SECONDS = 600;

/** A DICOM UID: dot-separated numeric components, at most 64 characters. */
const uid = z
	.string()
	.max(64)
	.regex(/^[0-9]+(\.[0-9]+)*$/);

export const ticketRequest = z.object({
	organizationId: z.string().min(1).max(128),
	scope: z.enum(['view', 'download']),
	studyInstanceUids: z.array(uid).min(1).max(MAX_STUDIES),
	subject: z.object({
		kind: z.enum(['staff', 'patient']),
		id: z.string().min(1).max(128),
	}),
	ttlSeconds: z.number().int().min(1).optional(),
});
export type TicketRequest = z.infer<typeof ticketRequest>;

export const ticketRecord = z.object({
	ticketId: z.string(),
	secretHash: z.string(),
	organizationId: z.string(),
	scope: z.enum(['view', 'download']),
	studyInstanceUids: z.array(z.string()),
	subject: z.object({ kind: z.enum(['staff', 'patient']), id: z.string() }),
	issuedAt: z.number(),
	expiresAt: z.number(),
	revoked: z.boolean(),
});
export type TicketRecord = z.infer<typeof ticketRecord>;

/** Where tickets live. Redis in production, a map in a spec. */
export interface TicketStore {
	get(ticketId: string): Promise<TicketRecord | undefined>;
	put(record: TicketRecord, ttlSeconds: number): Promise<void>;
}

const ticketCache = defineCache({
	name: 'dicom:ticket',
	key: (ticketId: string) => ticketId,
	ttl: MAX_TTL_SECONDS + GRACE_SECONDS,
	schema: ticketRecord,
});

export function redisTicketStore(client: RedisClient): TicketStore {
	const cache = bindCache(client, ticketCache);
	return {
		get: (ticketId) => cache.get(ticketId),
		put: (record, ttlSeconds) =>
			cache.set(record.ticketId, record, { ttl: ttlSeconds }),
	};
}

export interface IssuedTicket {
	readonly ticketId: string;
	readonly ticket: string;
	readonly expiresAt: string;
}

export type TicketFailure =
	| { code: 'ticket.invalid'; status: 401 }
	| { code: 'ticket.expired'; status: 401 }
	| { code: 'ticket.revoked'; status: 401 }
	| { code: 'ticket.scope'; status: 403 };

export type Verification =
	{ ok: true; record: TicketRecord } | ({ ok: false } & TicketFailure);

export interface TicketService {
	issue(request: TicketRequest): Promise<IssuedTicket>;
	/** Idempotent: an unknown or already revoked ticket is not an error. */
	revoke(ticketId: string): Promise<void>;
	/**
	 * What the gateway calls on every ticketed request. A ticket is held to the
	 * studies it lists and to its exact scope (`download` does not imply `view`).
	 */
	verify(
		ticket: string,
		requirement?: {
			readonly studyInstanceUid?: string;
			readonly scope?: 'view' | 'download';
		},
	): Promise<Verification>;
}

const random = (bytes: number) =>
	Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString(
		'base64url',
	);

const hash = (secret: string) =>
	new Bun.CryptoHasher('sha256').update(secret).digest('hex');

export function createTicketService(options: {
	readonly store: TicketStore;
	readonly now?: () => number;
}): TicketService {
	const { store } = options;
	const now = options.now ?? Date.now;

	return {
		async issue(request) {
			const ttl = request.ttlSeconds ?? DEFAULT_TTL_SECONDS;
			const issuedAt = now();
			const ticketId = `tkt_${random(12)}`;
			const secret = random(32);
			const record: TicketRecord = {
				ticketId,
				secretHash: hash(secret),
				organizationId: request.organizationId,
				scope: request.scope,
				studyInstanceUids: [...new Set(request.studyInstanceUids)],
				subject: request.subject,
				issuedAt,
				expiresAt: issuedAt + ttl * 1000,
				revoked: false,
			};
			await store.put(record, ttl + GRACE_SECONDS);
			return {
				ticketId,
				ticket: `${ticketId}.${secret}`,
				expiresAt: new Date(record.expiresAt).toISOString(),
			};
		},

		async revoke(ticketId) {
			const record = await store.get(ticketId);
			if (!record || record.revoked) return;
			const remaining = Math.ceil((record.expiresAt - now()) / 1000);
			await store.put(
				{ ...record, revoked: true },
				Math.max(remaining, 0) + GRACE_SECONDS,
			);
		},

		async verify(ticket, requirement = {}) {
			const invalid = {
				ok: false,
				code: 'ticket.invalid',
				status: 401,
			} as const;
			const dot = ticket.indexOf('.');
			if (dot <= 0 || ticket.length > 256) return invalid;
			const record = await store.get(ticket.slice(0, dot));
			if (!record) return invalid;
			const given = Buffer.from(hash(ticket.slice(dot + 1)));
			const stored = Buffer.from(record.secretHash);
			if (given.length !== stored.length || !timingSafeEqual(given, stored))
				return invalid;
			if (record.revoked)
				return { ok: false, code: 'ticket.revoked', status: 401 };
			if (record.expiresAt <= now())
				return { ok: false, code: 'ticket.expired', status: 401 };
			if (
				(requirement.scope && requirement.scope !== record.scope) ||
				(requirement.studyInstanceUid &&
					!record.studyInstanceUids.includes(requirement.studyInstanceUid))
			)
				return { ok: false, code: 'ticket.scope', status: 403 };
			return { ok: true, record };
		},
	};
}
