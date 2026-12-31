import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { ImportRecord } from './store';

const SCHEME = /^ImportTicket[ ]+([0-9a-f-]{36})\.([A-Za-z0-9_-]{43})$/i;

const hash = (secret: string) =>
	createHash('sha256').update(secret).digest('hex');

function sameHash(a: string, b: string): boolean {
	const left = Buffer.from(a, 'hex');
	const right = Buffer.from(b, 'hex');
	return left.length === right.length && timingSafeEqual(left, right);
}

/** A new upload ticket; only its hash is kept. */
export function mintUploadTicket(importId: string) {
	const secret = randomBytes(32).toString('base64url');
	return { ticket: `${importId}.${secret}`, ticketHash: hash(secret) };
}

/** Whether the header carries this import's ticket. */
export function holdsUploadTicket(
	authorization: string | null,
	importId: string,
	record: ImportRecord | undefined,
): record is ImportRecord {
	const match = SCHEME.exec(authorization ?? '');
	return !(
		!match ||
		match[1]?.toLowerCase() !== importId ||
		// Ownerless (written by an older server): nobody could ever read it.
		record?.clientId === undefined ||
		!sameHash(record.ticketHash, hash(match[2] ?? ''))
	);
}
