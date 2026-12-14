import type { RedisClient } from 'bun';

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

export function redisEventsState(client: RedisClient): EventsState {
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
			await client.hset(EMITTED_KEY, studyInstanceUid, String(instanceCount));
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
