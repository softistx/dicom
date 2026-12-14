/** What the Redis state needs of the client (a Bun `RedisClient` fits). */
export interface EmittedHashClient {
	get(key: string): Promise<string | null>;
	set(key: string, value: string): Promise<unknown>;
	hget(key: string, field: string): Promise<string | null | undefined>;
	hset(key: string, field: string, value: string): Promise<unknown>;
	send(command: string, args: string[]): Promise<unknown>;
}

/** How long a study's last emission is remembered: 90 days. */
export const DEFAULT_EMITTED_RETENTION_SECONDS = 90 * 24 * 3600;

/**
 * Writes one field of an "emitted" hash and gives that field its own expiry
 * (`HEXPIRE`, Redis 7.4 or later), so the hash cannot grow without bound. A
 * change replayed after the retention would emit again; the events are
 * idempotent downstream (their id is a hash of the study).
 */
export async function setEmittedField(
	client: Pick<EmittedHashClient, 'hset' | 'send'>,
	key: string,
	field: string,
	value: string,
	retentionSeconds: number,
): Promise<void> {
	await client.hset(key, field, value);
	await client.send('HEXPIRE', [
		key,
		String(retentionSeconds),
		'FIELDS',
		'1',
		field,
	]);
}

/**
 * What the events follower must keep across restarts: the change-feed
 * position, and for each study the instance count of its last emission (so a
 * replay emits nothing twice and `update` is known).
 */
export interface EventsState {
	getSince(): Promise<number>;
	setSince(seq: number): Promise<void>;
	/** The instance count at the study's last emission, or null when never emitted. */
	getEmitted(studyInstanceUid: string): Promise<number | null>;
	setEmitted(studyInstanceUid: string, instanceCount: number): Promise<void>;
}

const SINCE_KEY = 'dicom:events:since';
const EMITTED_KEY = 'dicom:events:emitted';

export function redisEventsState(
	client: EmittedHashClient,
	retentionSeconds = DEFAULT_EMITTED_RETENTION_SECONDS,
): EventsState {
	return {
		async getSince() {
			const value = await client.get(SINCE_KEY);
			const parsed = value === null ? 0 : Number(value);
			return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
		},
		async setSince(seq) {
			await client.set(SINCE_KEY, String(seq));
		},
		async getEmitted(studyInstanceUid) {
			const value = await client.hget(EMITTED_KEY, studyInstanceUid);
			if (value === null || value === undefined) return null;
			const parsed = Number(value);
			return Number.isInteger(parsed) ? parsed : null;
		},
		async setEmitted(studyInstanceUid, instanceCount) {
			await setEmittedField(
				client,
				EMITTED_KEY,
				studyInstanceUid,
				String(instanceCount),
				retentionSeconds,
			);
		},
	};
}

export function memoryEventsState(): EventsState & {
	readonly emitted: Map<string, number>;
} {
	let since = 0;
	const emitted = new Map<string, number>();
	return {
		emitted,
		getSince: async () => since,
		setSince: async (seq) => {
			since = seq;
		},
		getEmitted: async (uid) => emitted.get(uid) ?? null,
		setEmitted: async (uid, count) => {
			emitted.set(uid, count);
		},
	};
}
