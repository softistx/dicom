import { createLogger } from '@softistx/telemetry';
import { z } from 'zod';
import type { StudyDraft } from '../events/study-events';
import { OrthancError } from '../orthanc';
import { deriveUid } from '../uid';
import type { ManifestInstance } from './archive';
import { type Answer, type ImportContext, refuse } from './context';
import { DicomError, UID } from './dicom-read';
import { PATIENT_TEXT, rewritePatient, type UidRemap } from './dicom-rewrite';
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

/** One store of an instance in Orthanc may take this long (large instances over a slow disk). */
const POST_TIMEOUT_MS = 10 * 60 * 1000;

/** A `committing` import that has not moved for this long was left by a crash. */
export const STALE_COMMIT_MS = 15 * 60 * 1000;

/** The "importing" mark outlives the longest commit: the stale limit and a margin. */
export const IMPORTING_MARK_TTL_SECONDS = STALE_COMMIT_MS / 1000 + 15 * 60;

/** Orthanc's `/studies/{id}` answer, the part read here. */
interface StudyView {
	// biome-ignore lint/style/useNamingConvention: Orthanc's JSON
	PatientMainDicomTags?: { PatientID?: string };
}

const SAFE_ID = /^[0-9a-f-]{20,64}$/;

/** The PatientIDs of the studies Orthanc holds under a StudyInstanceUID. */
async function holders(
	context: ImportContext,
	studyInstanceUid: string,
): Promise<(string | null)[]> {
	const hits = await context.orthanc.lookup(studyInstanceUid);
	const ids: (string | null)[] = [];
	for (const hit of hits) {
		if (hit.Type !== 'Study' || !SAFE_ID.test(hit.ID)) continue;
		const study = await context.orthanc.getJson<StudyView>(
			`/studies/${hit.ID}`,
		);
		ids.push(study.PatientMainDicomTags?.PatientID ?? null);
	}
	return ids;
}

/**
 * Whether the study must be stored under new UIDs: Orthanc keys a study by
 * (PatientID, StudyInstanceUID), so a UID another patient already holds would
 * leave two studies under one UID. The new UID is derived from the import id,
 * so a commit sent again after a failure lands on the same UIDs, and a study
 * already stored under them by the failed try keeps the remap.
 */
async function needsRemap(
	context: ImportContext,
	studyInstanceUid: string,
	derivedStudyUid: string,
	patientId: string,
): Promise<boolean> {
	const existing = await holders(context, studyInstanceUid);
	if (existing.some((id) => id !== patientId)) return true;
	return (await holders(context, derivedStudyUid)).length > 0;
}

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
 * follower does not announce it half stored.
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

	const marked = new Set<string>();
	const clearMarks = async () => {
		for (const uid of marked)
			await context.marks.clearImporting(uid).catch(() => undefined);
		marked.clear();
	};

	try {
		const instances = await readManifest(context, importId);
		const result: {
			studyInstanceUid: string;
			originalStudyInstanceUid?: string;
			instanceCount: number;
			event: 'emitted' | 'unchanged';
		}[] = [];
		for (const originalUid of studyInstanceUids) {
			const derived = deriveUid(
				context.settings.uidRoot,
				importId,
				'study',
				originalUid,
			);
			const remapped = await needsRemap(
				context,
				originalUid,
				derived,
				identity.id,
			);
			const studyInstanceUid = remapped ? derived : originalUid;
			const mine = instances.filter(
				(one) => one.studyInstanceUid === originalUid,
			);
			// An abort that took over a stale commit must stop this one.
			if ((await context.store.get(importId))?.phase !== 'committing')
				throw new Error('the import is no longer committing');
			// Before the first post, so the follower never sees the study half stored.
			await context.marks.markImporting(
				studyInstanceUid,
				IMPORTING_MARK_TTL_SECONDS,
			);
			marked.add(studyInstanceUid);
			for (const instance of mine) {
				const bytes = await context.quarantine.bytes(instance.key);
				if (!bytes) throw new Error('an instance is missing from quarantine');
				const remap: UidRemap | undefined = remapped
					? {
							study: derived,
							series: deriveUid(
								context.settings.uidRoot,
								importId,
								'series',
								instance.seriesInstanceUid,
							),
							sop: deriveUid(
								context.settings.uidRoot,
								importId,
								'sop',
								instance.sopInstanceUid,
							),
						}
					: undefined;
				await context.orthanc.postInstance(
					rewritePatient(bytes, identity, new Date(context.now()), remap),
					{ timeoutMs: POST_TIMEOUT_MS },
				);
				// A long study keeps its mark alive.
				await context.marks.markImporting(
					studyInstanceUid,
					IMPORTING_MARK_TTL_SECONDS,
				);
			}
			const summary = record.studies.find(
				(one) => one.studyInstanceUid === originalUid,
			);
			if (!summary) throw new Error('study summary missing');
			const draft: StudyDraft = {
				organizationId: record.organizationId,
				studyInstanceUid,
				accessionNumber: null,
				source: 'import',
				importId,
				dicomPatient: { ...summary.dicomPatient, id: identity.id },
				modalities: summary.modalities,
				studyDate: summary.studyDate,
				description: summary.description,
				seriesCount: new Set(mine.map((one) => one.seriesInstanceUid)).size,
				instanceCount: mine.length,
			};
			const event = await context.events.emit(draft, importId);
			await context.marks.clearImporting(studyInstanceUid);
			marked.delete(studyInstanceUid);
			result.push({
				studyInstanceUid,
				...(remapped ? { originalStudyInstanceUid: originalUid } : {}),
				instanceCount: mine.length,
				event,
			});
		}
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
		await clearMarks();
		await release().catch(() => undefined);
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
