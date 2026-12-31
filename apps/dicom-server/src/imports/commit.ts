import { RedisError } from '@softistx/redis';
import { createLogger } from '@softistx/telemetry';
import { z } from 'zod';
import { OrthancError } from '../orthanc';
import type { ManifestInstance } from './archive';
import { claimForCommit, markCommitted, releaseClaim } from './commit-claim';
import { type StoredStudy, storeStudy } from './commit-study';
import { type Answer, type ImportContext, refuse } from './context';
import { DicomError, UID } from './dicom-read';
import { PATIENT_TEXT } from './dicom-rewrite';
import type { ImportCaller } from './owner';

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

/** The answer to a commit that did not go through; the import is already back to `parsed`. */
function commitFailure(importId: string, error: unknown): Answer {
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

	const claim = await claimForCommit(
		context,
		importId,
		studyInstanceUids,
		caller,
	);
	if (!claim.record) return claim.answer;
	const { record } = claim;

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
		await markCommitted(context, importId, body);
		await context.quarantine.purge(importId);
		log.info('import committed', { importId, studies: result.length });
		return { status: 200, body };
	} catch (error) {
		await releaseClaim(context, importId).catch(() => undefined);
		return commitFailure(importId, error);
	}
}
