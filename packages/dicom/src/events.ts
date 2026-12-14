/**
 * The "images received" event (docs/contract.md): what dicom-server puts on the
 * Redis queue `dicom-study-received`, and the typed consumer for the consuming app.
 *
 * Nothing here imports Redis: `consumeStudyReceived` takes any queue that has a
 * `work(handler)` method, such as one bound with `bindQueue` from `@softistx/redis`.
 * The payload carries patient fields by contract: never log it whole.
 */

/** The Redis queue name, the same in dicom-server and in the consuming app. */
export const STUDY_RECEIVED_QUEUE = 'dicom-study-received';

export interface StudyReceivedEvent {
	/** Stable across a retry of the same emission; a consumer deduplicates on it. */
	readonly eventId: string;
	/** From the worklist entry matched by accession number, else the sending AE title's mapping, else null. */
	readonly organizationId: string | null;
	readonly studyInstanceUid: string;
	readonly accessionNumber: string | null;
	/** True when instances arrived after an earlier emission for this study. */
	readonly update: boolean;
	readonly source: 'modality' | 'import';
	readonly importId: string | null;
	readonly dicomPatient: {
		readonly id: string | null;
		readonly name: string | null;
		/** `YYYY-MM-DD`, or null. */
		readonly birthDate: string | null;
		readonly sex: string | null;
	};
	readonly modalities: readonly string[];
	/** `YYYY-MM-DD`, or null. */
	readonly studyDate: string | null;
	readonly description: string | null;
	readonly seriesCount: number;
	readonly instanceCount: number;
	/** ISO 8601 instant. */
	readonly receivedAt: string;
}

const isString = (value: unknown): value is string => typeof value === 'string';
const isNullableString = (value: unknown): value is string | null =>
	value === null || isString(value);
const isCount = (value: unknown): value is number =>
	typeof value === 'number' && Number.isInteger(value) && value >= 0;

/** Narrows a queue payload to a `StudyReceivedEvent`; false for anything else. */
export function isStudyReceivedEvent(
	value: unknown,
): value is StudyReceivedEvent {
	if (typeof value !== 'object' || value === null) return false;
	const v = value as { [K in keyof StudyReceivedEvent]?: unknown };
	const patient = v.dicomPatient as
		| {
				[K in keyof StudyReceivedEvent['dicomPatient']]?: unknown;
		  }
		| null;
	return (
		isString(v.eventId) &&
		isNullableString(v.organizationId) &&
		isString(v.studyInstanceUid) &&
		isNullableString(v.accessionNumber) &&
		typeof v.update === 'boolean' &&
		(v.source === 'modality' || v.source === 'import') &&
		isNullableString(v.importId) &&
		typeof patient === 'object' &&
		patient !== null &&
		isNullableString(patient.id) &&
		isNullableString(patient.name) &&
		isNullableString(patient.birthDate) &&
		isNullableString(patient.sex) &&
		Array.isArray(v.modalities) &&
		v.modalities.every(isString) &&
		isNullableString(v.studyDate) &&
		isNullableString(v.description) &&
		isCount(v.seriesCount) &&
		isCount(v.instanceCount) &&
		isString(v.receivedAt)
	);
}

/** The part of a `@softistx/redis` queue that a consumer uses. */
export interface StudyReceivedQueue {
	work(
		handler: (job: { id: string; data: unknown }) => Promise<unknown> | unknown,
		options?: { concurrency?: number },
	): unknown;
}

/**
 * Runs `handler` for each study event, delivered at least once: the handler
 * must be safe to repeat (deduplicate on `event.eventId`). A payload that is
 * not a `StudyReceivedEvent` throws, so the queue retries then fails the job.
 *
 * ```ts
 * const queue = bindQueue(client, defineQueue({ name: STUDY_RECEIVED_QUEUE, schema }));
 * consumeStudyReceived(queue, async (event) => { ... });
 * ```
 */
export function consumeStudyReceived(
	queue: StudyReceivedQueue,
	handler: (event: StudyReceivedEvent) => Promise<void> | void,
	options?: { concurrency?: number },
): unknown {
	return queue.work(async (job) => {
		if (!isStudyReceivedEvent(job.data)) {
			throw new Error(
				`Job ${job.id} of ${STUDY_RECEIVED_QUEUE} is not a study-received event`,
			);
		}
		await handler(job.data);
	}, options);
}
