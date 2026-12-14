// biome-ignore-all lint/style/useNamingConvention: Orthanc's REST JSON names its fields in PascalCase
import { createHash } from 'node:crypto';
import { createLogger } from '@softistx/telemetry';
import type { DoseReportEvent } from '../../../../packages/dicom/src/dose';
import { type OrthancClient, OrthancError } from '../orthanc';
import { type Item, isRdsr, parseRdsr } from './rdsr';
import {
	DEFAULT_EMITTED_RETENTION_SECONDS,
	type EmittedHashClient,
	setEmittedField,
} from './state';
import type { StudyDraft } from './study-events';

/**
 * Emits `dicom-dose-report` (docs/contract.md, "RDSR dose event") for a stable
 * study that holds a Radiation Dose Structured Report. The Orthanc follower
 * calls `extract` right after the study's own event; a study without an RDSR
 * emits nothing ("no dose data" is the absence of an event).
 *
 * Idempotent: the `eventId` is a hash of the study and the report's SOP instance
 * UID, the job is added under it (a repeat keeps the first job), and the study's
 * last emitted id is kept so a later stable event for the same report adds
 * nothing. A new or replaced report is a new SOP instance, so a new event.
 * Several reports in one study: the latest by content date and time wins.
 * A report that cannot be parsed is logged and skipped; Orthanc or Redis
 * failures throw, so the follower retries the change.
 */

const log = createLogger('dicom-server.dose');

/** The producer side of the queue: the `add` of a `@softistx/redis` queue. */
export interface DoseEventQueue {
	add(data: DoseReportEvent, options: { id: string }): Promise<unknown>;
}

/** The study's last emitted dose event id, kept across restarts. */
export interface DoseState {
	getEmitted(studyInstanceUid: string): Promise<string | null>;
	setEmitted(studyInstanceUid: string, eventId: string): Promise<void>;
}

const EMITTED_KEY = 'dicom:events:dose-emitted';

export function redisDoseState(
	client: Pick<EmittedHashClient, 'hget' | 'hset' | 'send'>,
	retentionSeconds = DEFAULT_EMITTED_RETENTION_SECONDS,
): DoseState {
	return {
		async getEmitted(uid) {
			return (await client.hget(EMITTED_KEY, uid)) ?? null;
		},
		async setEmitted(uid, eventId) {
			await setEmittedField(
				client,
				EMITTED_KEY,
				uid,
				eventId,
				retentionSeconds,
			);
		},
	};
}

export function memoryDoseState(): DoseState {
	const map = new Map<string, string>();
	return {
		getEmitted: async (uid) => map.get(uid) ?? null,
		setEmitted: async (uid, id) => {
			map.set(uid, id);
		},
	};
}

export type DoseResult = 'emitted' | 'unchanged' | 'no-dose-data';

export interface DoseReports {
	/** `orthancStudyId` is Orthanc's own id of the stable study. */
	extract(orthancStudyId: string, study: StudyDraft): Promise<DoseResult>;
}

interface OrthancSeries {
	MainDicomTags?: { Modality?: string };
	Instances?: string[];
}

export function createDoseReports(options: {
	readonly orthanc: OrthancClient;
	readonly queue: DoseEventQueue;
	readonly state: DoseState;
	readonly now?: () => Date;
}): DoseReports {
	const now = options.now ?? (() => new Date());
	return {
		async extract(orthancStudyId, study) {
			const found = await readReports(options.orthanc, orthancStudyId);
			const latest = found.sort(
				(a, b) =>
					(b.values.reportedAt ?? '').localeCompare(
						a.values.reportedAt ?? '',
					) || b.sopInstanceUid.localeCompare(a.sopInstanceUid),
			)[0];
			if (!latest) return 'no-dose-data';
			const eventId = createHash('sha256')
				.update(
					['dose', study.studyInstanceUid, latest.sopInstanceUid].join('|'),
				)
				.digest('hex')
				.slice(0, 32);
			if (
				(await options.state.getEmitted(study.studyInstanceUid)) === eventId
			) {
				return 'unchanged';
			}
			const { values } = latest;
			const event: DoseReportEvent = {
				eventId,
				organizationId: study.organizationId,
				studyInstanceUid: study.studyInstanceUid,
				accessionNumber: study.accessionNumber,
				modality:
					values.modality ??
					study.modalities.find((modality) => modality !== 'SR') ??
					null,
				ctdiVolMaxMGy: values.ctdiVolMaxMGy,
				dlpTotalMGyCm: values.dlpTotalMGyCm,
				dapTotalGyCm2: values.dapTotalGyCm2,
				fluoroscopyTimeSeconds: values.fluoroscopyTimeSeconds,
				irradiationEvents: values.irradiationEvents,
				deviceSerial: values.deviceSerial,
				reportedAt: values.reportedAt ?? now().toISOString(),
			};
			await options.queue.add(event, { id: eventId });
			await options.state.setEmitted(study.studyInstanceUid, eventId);
			// Identifiers and counts only.
			log.info('dose report', {
				eventId,
				studyInstanceUid: study.studyInstanceUid,
				irradiationEvents: event.irradiationEvents.length,
			});
			return 'emitted';
		},
	};
}

async function readReports(orthanc: OrthancClient, orthancStudyId: string) {
	let series: OrthancSeries[];
	try {
		series = await orthanc.getJson<OrthancSeries[]>(
			`/studies/${encodeURIComponent(orthancStudyId)}/series?expand`,
		);
	} catch (error) {
		if (error instanceof OrthancError && error.code === 'orthanc.not-found') {
			return [];
		}
		throw error;
	}
	const reports: {
		sopInstanceUid: string;
		values: ReturnType<typeof parseRdsr>;
	}[] = [];
	for (const one of series) {
		if (one.MainDicomTags?.Modality !== 'SR') continue;
		for (const instanceId of one.Instances ?? []) {
			let tags: Item;
			try {
				tags = await orthanc.getJson<Item>(
					`/instances/${encodeURIComponent(instanceId)}/tags?simplify`,
				);
			} catch (error) {
				if (error instanceof OrthancError && error.code === 'orthanc.not-found')
					continue;
				throw error;
			}
			if (!isRdsr(tags)) continue;
			try {
				reports.push({
					sopInstanceUid:
						typeof tags.SOPInstanceUID === 'string'
							? tags.SOPInstanceUID
							: instanceId,
					values: parseRdsr(tags),
				});
			} catch (error) {
				log.warn('dose report unreadable, skipped', {
					instanceId,
					error: error instanceof Error ? error.message : 'unknown',
				});
			}
		}
	}
	return reports;
}
