import type { OrthancClient, OrthancLookupHit } from '../orthanc';

export type StudyLookup = (
	uid: string,
	options?: { readonly recent?: boolean },
) => Promise<readonly OrthancLookupHit[]>;

/**
 * The Study hits Orthanc holds for a UID. They are asked again on every request,
 * except frames: a viewer's burst of them may reuse an answer up to one second
 * old, so that it costs one lookup, not one each. Anything older could keep
 * serving a UID that a second patient's study has just taken.
 */
export function studyLookup(
	orthanc: Pick<OrthancClient, 'lookup'>,
	timeoutMs: number | undefined,
): StudyLookup {
	const TtlMs = 1000;
	const MaxEntries = 1000;
	const cache = new Map<
		string,
		{ readonly until: number; readonly hits: readonly OrthancLookupHit[] }
	>();
	return async (uid, options = {}) => {
		const now = Date.now();
		const cached = cache.get(uid);
		if (options.recent && cached && cached.until > now) return cached.hits;
		const hits = (
			await orthanc.lookup(uid, { ...(timeoutMs ? { timeoutMs } : {}) })
		).filter((entry) => entry.Type === 'Study');
		// An empty answer is never kept: a study stored a moment later must be found.
		if (hits.length === 0) cache.delete(uid);
		else {
			if (cache.size >= MaxEntries) cache.clear();
			cache.set(uid, { until: now + TtlMs, hits });
		}
		return hits;
	};
}
