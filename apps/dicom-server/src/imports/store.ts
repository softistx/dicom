import { withLock } from '@softistx/redis';
import type { RedisClient } from 'bun';
import { type ImportRecord, importRecord } from './import-record';

/**
 * Where an import's state lives: one JSON record in Redis (so every instance of
 * the server sees it and a restart keeps it), and the instances in object
 * storage under `quarantine/<importId>/`. Both ports have an in-memory
 * implementation for specs.
 */

export {
	memoryQuarantine,
	type QuarantineBucket,
	s3Quarantine,
} from './quarantine-store';
export { type ImportRecord, importRecord };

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
