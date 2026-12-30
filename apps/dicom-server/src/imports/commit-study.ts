/**
 * The storing of one study at commit: under the study's lock, decides whether it
 * needs new UIDs, rewrites and posts its instances, and announces it.
 */
import { RedisError } from '@softistx/redis';
import { createLogger } from '@softistx/telemetry';
import type { StudyDraft } from '../events/study-events';
import { deriveUid } from '../uid';
import type { ManifestInstance } from './archive';
import type { ImportContext } from './context';
import {
	type PatientIdentity,
	rewritePatient,
	type UidRemap,
} from './dicom-rewrite';
import type { ImportRecord } from './store';

const log = createLogger('dicom-server.imports');

/** One store of an instance in Orthanc may take this long (large instances over a slow disk). */
const POST_TIMEOUT_MS = 10 * 60 * 1000;

/** A `committing` import that has not moved for this long was left by a crash. */
export const STALE_COMMIT_MS = 15 * 60 * 1000;

/** The "importing" mark outlives the longest commit: the stale limit and a margin. */
export const IMPORTING_MARK_TTL_SECONDS = STALE_COMMIT_MS / 1000 + 15 * 60;

export interface StoredStudy {
	studyInstanceUid: string;
	originalStudyInstanceUid?: string;
	instanceCount: number;
	event: 'emitted' | 'unchanged';
}

export interface StudyToStore {
	readonly record: ImportRecord;
	readonly originalUid: string;
	readonly identity: PatientIdentity;
	/** Every instance of the import; only the study's are stored. */
	readonly instances: readonly ManifestInstance[];
}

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

/**
 * Runs `work` while holding the lock of a study UID. A lease that ran out under
 * a very long study is logged, not failed: the study is stored by then, and a
 * retry would decide its UIDs again beside whatever ran meanwhile.
 */
async function underStudyLock<T>(
	context: ImportContext,
	studyInstanceUid: string,
	work: () => Promise<T>,
): Promise<T> {
	let outcome: { readonly value: T } | undefined;
	try {
		await context.studyLocker.run(studyInstanceUid, async () => {
			outcome = { value: await work() };
		});
	} catch (error) {
		const expired = error instanceof RedisError && error.code === 'LOCK_LOST';
		if (!(expired && outcome)) throw error;
		log.warn('import commit: the study lock expired before the study ended');
	}
	if (!outcome) throw new Error('the study was not stored');
	return outcome.value;
}

/** Rewrites and posts the study's instances under its decided UIDs. */
async function postInstances(
	context: ImportContext,
	study: StudyToStore,
	mine: readonly ManifestInstance[],
	target: { readonly uid: string; readonly remapped: boolean },
) {
	const { importId } = study.record;
	const derive = (kind: 'series' | 'sop', original: string) =>
		deriveUid(context.settings.uidRoot, importId, kind, original);
	for (const instance of mine) {
		const bytes = await context.quarantine.bytes(instance.key);
		if (!bytes) throw new Error('an instance is missing from quarantine');
		const remap: UidRemap | undefined = target.remapped
			? {
					study: target.uid,
					series: derive('series', instance.seriesInstanceUid),
					sop: derive('sop', instance.sopInstanceUid),
				}
			: undefined;
		await context.orthanc.postInstance(
			rewritePatient(bytes, study.identity, new Date(context.now()), remap),
			{ timeoutMs: POST_TIMEOUT_MS },
		);
		// A long study keeps its mark alive.
		await context.marks.markImporting(target.uid, IMPORTING_MARK_TTL_SECONDS);
	}
}

/**
 * Stores one study of a committing import. The lock of its original UID is held
 * from the decision to the event, so two imports committing the same UID for
 * different patients cannot both keep it.
 */
export function storeStudy(
	context: ImportContext,
	study: StudyToStore,
): Promise<StoredStudy> {
	const { record, originalUid, identity } = study;
	const { importId } = record;
	const summary = record.studies.find(
		(one) => one.studyInstanceUid === originalUid,
	);
	if (!summary) throw new Error('study summary missing');
	const mine = study.instances.filter(
		(one) => one.studyInstanceUid === originalUid,
	);
	const derived = deriveUid(
		context.settings.uidRoot,
		importId,
		'study',
		originalUid,
	);
	return underStudyLock(context, originalUid, async () => {
		const remapped = await needsRemap(
			context,
			originalUid,
			derived,
			identity.id,
		);
		const studyInstanceUid = remapped ? derived : originalUid;
		// An abort that took over a stale commit must stop this one.
		if ((await context.store.get(importId))?.phase !== 'committing')
			throw new Error('the import is no longer committing');
		// Before the first post, so the follower never sees the study half stored.
		await context.marks.markImporting(
			studyInstanceUid,
			IMPORTING_MARK_TTL_SECONDS,
		);
		try {
			await postInstances(context, study, mine, {
				uid: studyInstanceUid,
				remapped,
			});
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
			return {
				studyInstanceUid,
				...(remapped ? { originalStudyInstanceUid: originalUid } : {}),
				instanceCount: mine.length,
				event,
			};
		} finally {
			// Failed or done, the mark goes: it also expires by itself.
			await context.marks
				.clearImporting(studyInstanceUid)
				.catch(() => undefined);
		}
	});
}
