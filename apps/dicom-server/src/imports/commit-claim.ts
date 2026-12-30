import { STALE_COMMIT_MS, type StoredStudy } from './commit-study';
import {
	type Answer,
	type ImportContext,
	recordTtlSeconds,
	refuse,
} from './context';
import { type ImportCaller, owns } from './owner';
import type { ImportRecord } from './store';

/** The import taken for a commit, or the answer that ends the request. */
export type Claim =
	| { readonly record: ImportRecord }
	| { readonly record?: undefined; readonly answer: Answer };

/** Puts the import in `committing`, when the caller owns it and it allows the studies. */
export function claimForCommit(
	context: ImportContext,
	importId: string,
	studyInstanceUids: readonly string[],
	caller: ImportCaller,
): Promise<Claim> {
	return context.locker.run(importId, async (): Promise<Claim> => {
		const record = await context.store.get(importId);
		if (!record || !owns(record, caller))
			return { answer: refuse(404, 'import.not-found') };
		if (record.phase === 'committed' && record.result)
			return { answer: { status: 200, body: record.result } };
		const stale = context.now() - record.phaseAt >= STALE_COMMIT_MS;
		if (record.phase === 'committing' && !stale)
			return { answer: refuse(409, 'import.busy') };
		if (record.phase !== 'parsed' && record.phase !== 'committing')
			return { answer: refuse(409, 'import.state') };
		const known = new Set(record.studies.map((one) => one.studyInstanceUid));
		if (studyInstanceUids.some((uid) => !known.has(uid)))
			return { answer: refuse(422, 'import.unknown-study') };
		if (
			record.errors.some(
				(one) =>
					one.code === 'import.patient-mismatch' &&
					studyInstanceUids.includes(one.studyInstanceUid ?? ''),
			)
		)
			return { answer: refuse(422, 'import.patient-mismatch') };
		const next: ImportRecord = {
			...record,
			phase: 'committing',
			phaseAt: context.now(),
		};
		await context.store.put(next, recordTtlSeconds(context.settings));
		return { record: next };
	});
}

/** Back to `parsed`, so a failed commit can be retried. */
export function releaseClaim(context: ImportContext, importId: string) {
	return context.locker.run(importId, async () => {
		const current = await context.store.get(importId);
		if (current?.phase === 'committing')
			await context.store.put(
				{ ...current, phase: 'parsed', phaseAt: context.now() },
				recordTtlSeconds(context.settings),
			);
	});
}

export function markCommitted(
	context: ImportContext,
	importId: string,
	result: { studies: StoredStudy[] },
) {
	return context.locker.run(importId, async () => {
		const current = await context.store.get(importId);
		if (!current) return;
		await context.store.put(
			{ ...current, phase: 'committed', phaseAt: context.now(), result },
			recordTtlSeconds(context.settings),
		);
	});
}
