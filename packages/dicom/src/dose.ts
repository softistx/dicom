/**
 * The RDSR dose event (docs/contract.md): what dicom-server puts on the Redis
 * queue `dicom-dose-report` when a study holds a Radiation Dose Structured
 * Report, and the typed consumer for the consuming app.
 *
 * Units are fixed by the field names: mGy (CTDIvol), mGy.cm (DLP), Gy.cm2 (DAP),
 * seconds. A value the report does not carry is null. Nothing here imports
 * Redis: `consumeDoseReport` takes any queue that has a `work(handler)` method.
 */

/** The Redis queue name (no colon: `@softistx/redis` refuses it), the same in dicom-server and in the consuming app. */
export const DOSE_REPORT_QUEUE = 'dicom-dose-report';

/** One irradiation event of the report (a CT acquisition, or one exposure or fluoroscopy run). */
export interface DoseIrradiationEvent {
	/** The event's UID in the report, or null. */
	readonly uid: string | null;
	/** The acquisition type or event type, as the report's code meaning, or null. */
	readonly acquisitionType: string | null;
	/** Mean CTDIvol, mGy. */
	readonly ctdiVolMGy: number | null;
	/** Dose length product, mGy.cm. */
	readonly dlpMGyCm: number | null;
	/** Dose area product, Gy.cm2. */
	readonly dapGyCm2: number | null;
}

export interface DoseReportEvent {
	/** Stable across a retry and a re-read of the same report; a consumer deduplicates on it. */
	readonly eventId: string;
	readonly organizationId: string | null;
	readonly studyInstanceUid: string;
	readonly accessionNumber: string | null;
	/** `CT` when the report holds CT acquisitions, else the study's first imaging modality. */
	readonly modality: string | null;
	/** Highest mean CTDIvol among the CT acquisitions, mGy. */
	readonly ctdiVolMaxMGy: number | null;
	/** Total dose length product, mGy.cm. */
	readonly dlpTotalMGyCm: number | null;
	/** Total dose area product, Gy.cm2. */
	readonly dapTotalGyCm2: number | null;
	readonly fluoroscopyTimeSeconds: number | null;
	/** Every irradiation event of the report, with the exposure count its length. */
	readonly irradiationEvents: readonly DoseIrradiationEvent[];
	readonly deviceSerial: string | null;
	/** ISO 8601 instant of the report's content date and time (the emission time when it has none). */
	readonly reportedAt: string;
}

const isString = (value: unknown): value is string => typeof value === 'string';
const isNullableString = (value: unknown): value is string | null =>
	value === null || isString(value);
const isNullableNumber = (value: unknown): value is number | null =>
	value === null || (typeof value === 'number' && Number.isFinite(value));

function isIrradiationEvent(value: unknown): value is DoseIrradiationEvent {
	if (typeof value !== 'object' || value === null) return false;
	const v = value as { [K in keyof DoseIrradiationEvent]?: unknown };
	return (
		isNullableString(v.uid) &&
		isNullableString(v.acquisitionType) &&
		isNullableNumber(v.ctdiVolMGy) &&
		isNullableNumber(v.dlpMGyCm) &&
		isNullableNumber(v.dapGyCm2)
	);
}

/** Narrows a queue payload to a `DoseReportEvent`; false for anything else. */
export function isDoseReportEvent(value: unknown): value is DoseReportEvent {
	if (typeof value !== 'object' || value === null) return false;
	const v = value as { [K in keyof DoseReportEvent]?: unknown };
	return (
		isString(v.eventId) &&
		isNullableString(v.organizationId) &&
		isString(v.studyInstanceUid) &&
		isNullableString(v.accessionNumber) &&
		isNullableString(v.modality) &&
		isNullableNumber(v.ctdiVolMaxMGy) &&
		isNullableNumber(v.dlpTotalMGyCm) &&
		isNullableNumber(v.dapTotalGyCm2) &&
		isNullableNumber(v.fluoroscopyTimeSeconds) &&
		Array.isArray(v.irradiationEvents) &&
		v.irradiationEvents.every(isIrradiationEvent) &&
		isNullableString(v.deviceSerial) &&
		isString(v.reportedAt)
	);
}

/** The part of a `@softistx/redis` queue that a consumer uses. */
export interface DoseReportQueue {
	work(
		handler: (job: { id: string; data: unknown }) => Promise<unknown> | unknown,
		options?: { concurrency?: number },
	): unknown;
}

/**
 * Runs `handler` for each dose report, delivered at least once: the handler
 * must be safe to repeat (deduplicate on `event.eventId`). A payload that is
 * not a `DoseReportEvent` throws, so the queue retries then fails the job. A
 * study without an RDSR has no event: "no dose data" is the absence of one.
 *
 * ```ts
 * const queue = bindQueue(client, defineQueue({ name: DOSE_REPORT_QUEUE, schema }));
 * consumeDoseReport(queue, async (event) => { ... });
 * ```
 */
export function consumeDoseReport(
	queue: DoseReportQueue,
	handler: (event: DoseReportEvent) => Promise<void> | void,
	options?: { concurrency?: number },
): unknown {
	return queue.work(async (job) => {
		if (!isDoseReportEvent(job.data)) {
			throw new Error(
				`Job ${job.id} of ${DOSE_REPORT_QUEUE} is not a dose-report event`,
			);
		}
		await handler(job.data);
	}, options);
}
