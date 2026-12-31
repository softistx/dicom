import type { Quarantine } from './archive';

/** The slice of a bound bucket the quarantine uses. */
export interface QuarantineBucket {
	put(key: string, body: string): Promise<void>;
	put(
		key: string,
		body: AsyncIterable<Uint8Array>,
		options: { size: number; type?: string; timeoutMs?: number },
	): Promise<void>;
	bytes(
		key: string,
		options?: { timeoutMs?: number },
	): Promise<Uint8Array | undefined>;
	text(
		key: string,
		options?: { timeoutMs?: number },
	): Promise<string | undefined>;
	delete(key: string, options?: { timeoutMs?: number }): Promise<void>;
	list(options?: {
		prefix?: string;
		limit?: number;
		cursor?: string | null;
	}): Promise<{
		items: { key: string; lastModified: Date | undefined }[];
		nextCursor: string | null;
	}>;
}

const PREFIX = 'quarantine/';
const prefixOf = (importId: string) => `${PREFIX}${importId}/`;

export function s3Quarantine(bucket: QuarantineBucket): Quarantine {
	return {
		async put(importId, name, body, size) {
			const key = `${prefixOf(importId)}${name}`;
			await bucket.put(key, body, { size, timeoutMs: 120_000 });
			return key;
		},
		bytes: (key) => bucket.bytes(key, { timeoutMs: 120_000 }),
		async putText(importId, name, text) {
			await bucket.put(`${prefixOf(importId)}${name}`, text);
		},
		text: (importId, name) => bucket.text(`${prefixOf(importId)}${name}`),
		async purge(importId) {
			let cursor: string | null = null;
			do {
				const page: Awaited<ReturnType<QuarantineBucket['list']>> =
					await bucket.list({
						prefix: prefixOf(importId),
						limit: 500,
						cursor,
					});
				for (const item of page.items) await bucket.delete(item.key);
				cursor = page.nextCursor;
			} while (cursor);
		},
		async list() {
			const newest = new Map<string, number>();
			let cursor: string | null = null;
			do {
				const page: Awaited<ReturnType<QuarantineBucket['list']>> =
					await bucket.list({ prefix: PREFIX, limit: 1000, cursor });
				for (const item of page.items) {
					const id = item.key.slice(PREFIX.length).split('/')[0];
					if (!id) continue;
					const at = item.lastModified?.getTime() ?? Date.now();
					newest.set(id, Math.max(newest.get(id) ?? 0, at));
				}
				cursor = page.nextCursor;
			} while (cursor);
			return newest;
		},
	};
}

export function memoryQuarantine(): Quarantine & {
	readonly objects: Map<string, Uint8Array>;
} {
	const objects = new Map<string, Uint8Array>();
	const encoder = new TextEncoder();
	return {
		objects,
		async put(importId, name, body, size) {
			const parts: Uint8Array[] = [];
			let total = 0;
			for await (const chunk of body) {
				parts.push(chunk);
				total += chunk.length;
			}
			if (total !== size) throw new Error('size mismatch');
			const all = new Uint8Array(total);
			let at = 0;
			for (const part of parts) {
				all.set(part, at);
				at += part.length;
			}
			const key = `${prefixOf(importId)}${name}`;
			objects.set(key, all);
			return key;
		},
		bytes: async (key) => objects.get(key),
		putText: async (importId, name, text) => {
			objects.set(`${prefixOf(importId)}${name}`, encoder.encode(text));
		},
		text: async (importId, name) => {
			const bytes = objects.get(`${prefixOf(importId)}${name}`);
			return bytes ? new TextDecoder().decode(bytes) : undefined;
		},
		async purge(importId) {
			for (const key of [...objects.keys()])
				if (key.startsWith(prefixOf(importId))) objects.delete(key);
		},
		async list() {
			const out = new Map<string, number>();
			for (const key of objects.keys()) {
				const id = key.slice(PREFIX.length).split('/')[0];
				if (id) out.set(id, 0);
			}
			return out;
		},
	};
}
