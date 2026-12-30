import { RedisError } from '@softistx/redis';
import { createLogger } from '@softistx/telemetry';
import { z } from 'zod';
import { OrthancError } from '../orthanc';
import type { ManifestInstance } from './archive';
import { STALE_COMMIT_MS, type StoredStudy, storeStudy } from './commit-study';
import { type Answer, type ImportContext, refuse } from './context';
import { DicomError, UID } from './dicom-read';
import { PATIENT_TEXT } from './dicom-rewrite';
import { type ImportCaller, owns } from './owner';
import type { ImportRecord } from './store';

const log = createLogger('dicom-server.imports');

const commitRequest = z.object({
	studyInstanceUids: z
		.array(z.string().max(64).regex(UID))
		.min(1)
		.max(1000)
		.refine((uids) => new Set(uids).size === uids.length),
	patient: z.object({
		id: z.string().regex(PATIENT_TEXT),
		issuer: z.string().regex(PATIENT_TEXT).nullish(),
	}),
});

async function readManifest(
	context: ImportContext,
	importId: string,
): Promise<readonly ManifestInstance[]> {
	const text = await context.quarantine.text(importId, 'manifest.json');
	if (text === undefined) throw new Error('the import manifest is missing');
	return (JSON.parse(text) as { instances: ManifestInstance[] }).instances;
}

/**
 * `POST /v1/imports/{id}/commit`: rewrites the patient tags of the chosen
 * studies (the originals stay in Original Attributes Sequence), stores them in
 * Orthanc, emits `dicom-study-received` with `source: "import"` and empties
 * quarantine. The studies not chosen are discarded with it. A study whose UID
 * Orthanc already holds for another patient is stored under new Study, Series
 * and SOP Instance UIDs (the event and the answer carry the new study UID).
 * While a study is being stored it carries an "importing" mark, so the events
 * follower does not announce it half stored, and the lock of its UID, so
 * another commit of the same UID waits (commit-study.ts).
 *
 * A failure part-way puts the import back to `parsed`: the instances already
 * stored are recognised by Orthanc as already stored when the commit is
 * retried, and the event is emitted once whatever the number of tries.
 */
export async function commitImport(
	context: ImportContext,
	importId: string,
	input: unknown,
	caller: ImportCaller,
): Promise<Answer> {
	const parsed = commitRequest.safeParse(input);
	if (!parsed.success) return refuse(400, 'import.request');
	const { studyInstanceUids, patient } = parsed.data;
	const identity = { id: patient.id, issuer: patient.issuer ?? null };

	const taken = await context.locker.run(importId, async () => {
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
		await context.store.put(
			next,
			context.settings.retentionSeconds + 7 * 24 * 3600,
		);
		return { record: next };
	});
	if (!taken.record) return taken.answer as Answer;
	const { record } = taken;

	const release = () =>
		context.locker.run(importId, async () => {
			const current = await context.store.get(importId);
			if (current?.phase === 'committing')
				await context.store.put(
					{ ...current, phase: 'parsed', phaseAt: context.now() },
					context.settings.retentionSeconds + 7 * 24 * 3600,
				);
		});

	try {
		const instances = await readManifest(context, importId);
		const result: StoredStudy[] = [];
		for (const originalUid of studyInstanceUids)
			result.push(
				await storeStudy(context, {
					record,
					originalUid,
					identity,
					instances,
				}),
			);
		const body = { studies: result };
		await context.locker.run(importId, async () => {
			const current = await context.store.get(importId);
			if (!current) return;
			await context.store.put(
				{
					...current,
					phase: 'committed',
					phaseAt: context.now(),
					result: body,
				},
				context.settings.retentionSeconds + 7 * 24 * 3600,
			);
		});
		await context.quarantine.purge(importId);
		log.info('import committed', { importId, studies: result.length });
		return { status: 200, body };
	} catch (error) {
		await release().catch(() => undefined);
		// Another commit holds one of the studies' UIDs: nothing is wrong, later.
		if (error instanceof RedisError && error.code === 'LOCK_HELD')
			return refuse(409, 'import.busy');
		if (error instanceof DicomError) {
			log.warn('import commit refused an instance', { importId });
			return refuse(422, 'import.unreadable');
		}
		if (error instanceof OrthancError) {
			log.warn('import commit: the imaging store failed', {
				importId,
				code: error.code,
			});
			return refuse(502, 'import.upstream');
		}
		log.warn('import commit failed', { importId });
		return refuse(503, 'import.unavailable');
	}
}
