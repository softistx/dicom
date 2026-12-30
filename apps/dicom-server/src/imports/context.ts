import type { EventsState } from '../events/state';
import type { StudyEvents } from '../events/study-events';
import type { OrthancClient } from '../orthanc';
import type { Quarantine } from './archive';
import type { ImportLocker, ImportRecord, ImportStore } from './store';

export interface ImportSettings {
	/** Where an upload is spooled before it is read (local disk, never object storage). */
	readonly tmpDir: string;
	readonly maxBytes: number;
	readonly maxFiles: number;
	readonly maxInstanceBytes: number;
	readonly ticketTtlSeconds: number;
	/** An import that is not committed is purged this long after its creation. */
	readonly retentionSeconds: number;
	/** The instance's UID root, for the new UIDs of a study that collides with another patient's. */
	readonly uidRoot: string;
}

/** How long a record is kept: the retention, then a week to answer for what happened. */
export const recordTtlSeconds = (settings: ImportSettings) =>
	settings.retentionSeconds + 7 * 24 * 3600;

export interface ImportContext {
	readonly store: ImportStore;
	readonly locker: ImportLocker;
	/** Serialises the commits that store the same original study UID. */
	readonly studyLocker: ImportLocker;
	readonly quarantine: Quarantine;
	readonly orthanc: Pick<OrthancClient, 'postInstance' | 'lookup' | 'getJson'>;
	readonly events: StudyEvents;
	/** The "importing" marks the events follower honours. */
	readonly marks: Pick<EventsState, 'markImporting' | 'clearImporting'>;
	readonly settings: ImportSettings;
	readonly now: () => number;
	/** The uploads running in this process, so an abort stops them. */
	readonly live: Map<string, AbortController>;
}

export const messages = {
	'import.request': 'The import request is not valid.',
	'import.not-found': 'No such import.',
	'import.ticket': 'The upload ticket is not valid.',
	'import.ticket-expired': 'The upload ticket has expired.',
	'import.state': 'The import is not in a state that allows this.',
	'import.busy':
		'The import or one of its studies is being committed; try again later.',
	'import.aborted': 'The import was aborted.',
	'import.too-large': 'The archive is larger than the import allows.',
	'import.unreadable': 'The archive cannot be read as DICOM files.',
	'import.patient-mismatch':
		'A study names several patient identifiers and cannot be committed.',
	'import.unknown-study': 'A requested study is not in this import.',
	'import.upstream': 'The imaging store did not take the studies.',
	'import.unavailable': 'The import could not be stored; try again.',
} as const;
export type ImportCode = keyof typeof messages;

export type AnswerStatus =
	200 | 201 | 204 | 400 | 401 | 404 | 409 | 413 | 422 | 502 | 503;

export interface Answer {
	readonly status: AnswerStatus;
	readonly body: unknown;
}

export const refuse = (
	status: Exclude<AnswerStatus, 200 | 201 | 204>,
	code: ImportCode,
): Answer => ({
	status,
	body: { code, message: messages[code] },
});

/** The `GET /v1/imports/{id}` body. */
export function describe(record: ImportRecord) {
	const status =
		record.phase === 'created' || record.phase === 'uploading'
			? 'uploading'
			: record.phase === 'failed'
				? 'failed'
				: 'parsed';
	// A remapped study shows the UID it was stored under, and the one it came with.
	const remapped = new Map(
		(record.result?.studies ?? []).flatMap((one) =>
			one.originalStudyInstanceUid
				? [[one.originalStudyInstanceUid, one.studyInstanceUid] as const]
				: [],
		),
	);
	const studies = record.studies.map((one) => {
		const stored = remapped.get(one.studyInstanceUid);
		return stored
			? {
					...one,
					studyInstanceUid: stored,
					originalStudyInstanceUid: one.studyInstanceUid,
				}
			: one;
	});
	return {
		importId: record.importId,
		status,
		committed: record.phase === 'committed',
		studies,
		errors: record.errors,
		skipped: record.skipped,
	};
}
