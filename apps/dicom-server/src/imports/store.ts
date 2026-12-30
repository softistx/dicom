import { withLock } from '@softistx/redis';
import type { RedisClient } from 'bun';
import { z } from 'zod';
import type { Quarantine } from './archive';

/**
 * Where an import's state lives: one JSON record in Redis (so every instance of
 * the server sees it and a restart keeps it), and the instances in object
 * storage under `quarantine/<importId>/`. Both ports have an in-memory
 * implementation for specs.
 */

const nullableString = z.string().nullable();
const issue = z.object({
	code: z.string(),
	message: z.string(),
	studyInstanceUid: z.string().optional(),
});
const skipCounts = z.object({
	notDicom: z.number(),
	dicomdir: z.number(),
	unsupported: z.number(),
	unsafeName: z.number(),
	symlink: z.number(),
	encrypted: z.number(),
	oversized: z.number(),
	duplicate: z.number(),
	corrupt: z.number(),
});
const study = z.object({
	studyInstanceUid: z.string(),
	dicomPatient: z.object({
		id: nullableString,
		name: nullableString,
		birthDate: nullableString,
		sex: nullableString,
	}),
	studyDate: nullableString,
	modalities: z.array(z.string()),
	description: nullableString,
	instanceCount: z.number(),
});

export const importRecord = z.object({
	importId: z.string(),
	organizationId: z.string(),
	/**
	 * The machine client that created the import: only it may read, commit or
	 * delete it. Absent on a record written before 1.2: no caller owns it.
	 */
	clientId: z.string().optional(),
	subject: z.string(),
	/** SHA-256 of the upload ticket's secret. */
	ticketHash: z.string(),
	ticketExpiresAt: z.number(),
	createdAt: z.number(),
	/** When the phase last changed (a stale `committing` can be retried). */
	phaseAt: z.number(),
	phase: z.enum([
		'created',
		'uploading',
		'parsed',
		'failed',
		'committing',
		'committed',
	]),
	studies: z.array(study),
	skipped: skipCounts.nullable(),
	errors: z.array(issue),
	/** What the commit answered, kept so a retry after a lost response gets the same answer. */
	result: z
		.object({
			studies: z.array(
				z.object({
					studyInstanceUid: z.string(),
					/** Set when the study was stored under new UIDs. */
					originalStudyInstanceUid: z.string().optional(),
					instanceCount: z.number(),
					event: z.enum(['emitted', 'unchanged']),
				}),
			),
		})
		.nullable(),
});
export type ImportRecord = z.infer<typeof importRecord>;

export interface ImportStore {
	get(importId: string): Promise<ImportRecord | undefined>;
	put(record: ImportRecord, ttlSeconds: number): Promise<void>;
	delete(importId: string): Promise<void>;
	/** Every import id the store still knows (the sweeper's index). */
	ids(): Promise<readonly string[]>;
}

/** Serialises work on one key (an import, a study UID) across instances of the server. */
export interface ImportLocker {
	run<T>(key: string, work: () => Promise<T>): Promise<T>;
}

const RECORD_KEY = 'dicom:import:';
const INDEX_KEY = 'dicom:imports';

export function redisImportStore(client: RedisClient): ImportStore {
	return {
		async get(importId) {
			const raw = await client.get(`${RECORD_KEY}${importId}`);
			if (raw === null || raw === undefined) return undefined;
			const parsed = importRecord.safeParse(JSON.parse(raw));
			return parsed.success ? parsed.data : undefined;
		},
		async put(record, ttlSeconds) {
			const key = `${RECORD_KEY}${record.importId}`;
			await client.set(key, JSON.stringify(record));
			await client.expire(key, ttlSeconds);
			await client.sadd(INDEX_KEY, record.importId);
		},
		async delete(importId) {
			await client.del(`${RECORD_KEY}${importId}`);
			await client.srem(INDEX_KEY, importId);
		},
		async ids() {
			return (await client.smembers(INDEX_KEY)) as string[];
		},
	};
}

export function redisImportLocker(client: RedisClient): ImportLocker {
	return {
		run: (importId, work) =>
			withLock(client, `dicom:import:lock:${importId}`, work, {
				ttl: 30_000,
				wait: 10_000,
			}),
	};
}

/**
 * How long a study's lock is held at most. A commit that crashed frees its
 * studies after this long; it is the lifetime of the "importing" mark too.
 */
const STUDY_LEASE_MS = 30 * 60 * 1000;

export function redisStudyLocker(client: RedisClient): ImportLocker {
	return {
		run: (studyInstanceUid, work) =>
			withLock(client, `dicom:import:study:${studyInstanceUid}`, work, {
				ttl: STUDY_LEASE_MS,
				wait: 10_000,
			}),
	};
}

export function memoryImportStore(): ImportStore & {
	readonly records: Map<string, ImportRecord>;
} {
	const records = new Map<string, ImportRecord>();
	return {
		records,
		get: async (importId) => records.get(importId),
		put: async (record) => {
			records.set(record.importId, structuredClone(record));
		},
		delete: async (importId) => {
			records.delete(importId);
		},
		ids: async () => [...records.keys()],
	};
}

export function memoryImportLocker(): ImportLocker {
	const tails = new Map<string, Promise<unknown>>();
	return {
		async run(key, work) {
			const before = tails.get(key) ?? Promise.resolve();
			const mine = before.catch(() => undefined).then(work);
			tails.set(key, mine);
			try {
				return await mine;
			} finally {
				if (tails.get(key) === mine) tails.delete(key);
			}
		},
	};
}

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
