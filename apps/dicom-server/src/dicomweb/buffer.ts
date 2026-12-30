import { rewriteLinks } from './links';

/**
 * The only answers the gateway holds in memory: metadata and search results,
 * whose retrieve links are rewritten. Each is bounded, and so is the number held
 * at once, since the container's memory is shared with the HTJ2K encoder.
 */

/** The largest JSON answer (or merged search) that is held. */
export const MAX_SEARCH_BYTES = 32 * 1024 * 1024;
/** Answers held at once; the others wait their turn, their bodies unread. */
export const BUFFERED_AT_ONCE = 2;

/** Takes a slot, or waits for one; the wait ends if the caller leaves. Returns its release. */
export type Hold = (signal: AbortSignal) => Promise<() => void>;

export function createSlots(size: number): Hold {
	let free = size;
	const queue: (() => void)[] = [];
	const giveBack = () => {
		const next = queue.shift();
		if (next) next();
		else free += 1;
	};
	return async (signal) => {
		signal.throwIfAborted();
		if (free > 0) free -= 1;
		else
			await new Promise<void>((resolve, reject) => {
				const grant = () => {
					signal.removeEventListener('abort', leave);
					resolve();
				};
				const leave = () => {
					queue.splice(queue.indexOf(grant), 1);
					reject(signal.reason);
				};
				signal.addEventListener('abort', leave, { once: true });
				queue.push(grant);
			});
		let held = true;
		return () => {
			if (!held) return;
			held = false;
			giveBack();
		};
	};
}

/**
 * The body as text; undefined past the size bound, or when it is not complete
 * within `deadlineMs` (a stalled answer must not keep its slot).
 */
export async function readLimited(
	response: Response,
	deadlineMs: number,
): Promise<string | undefined> {
	if (!response.body) return '';
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	let expired = false;
	const timer = setTimeout(() => {
		expired = true;
		void reader.cancel().catch(() => undefined);
	}, deadlineMs);
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > MAX_SEARCH_BYTES) {
				await reader.cancel().catch(() => undefined);
				return undefined;
			}
			chunks.push(value);
		}
	} finally {
		clearTimeout(timer);
	}
	return expired ? undefined : Buffer.concat(chunks).toString('utf8');
}

/** The answer with its links rewritten; undefined when it cannot be, so it is never sent as it was. */
export async function rewritten(
	response: Response,
	deadlineMs: number,
): Promise<string | undefined> {
	const text = await readLimited(response, deadlineMs);
	if (text === undefined) return undefined;
	let json: unknown;
	try {
		json = JSON.parse(text);
	} catch {
		return undefined;
	}
	return rewriteLinks(json) ? JSON.stringify(json) : undefined;
}
