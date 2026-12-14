// biome-ignore-all lint/style/useNamingConvention: Orthanc's REST JSON names its fields in PascalCase
import { createHash } from 'node:crypto';
import { createLogger } from '@softistx/telemetry';
import type { StudyReceivedEvent } from '../../../../packages/dicom/src/events';
import { type OrthancClient, OrthancError } from '../orthanc';
import type { OrganizationResolver } from './organization';
import type { EventsState } from './state';

/**
 * Emits `dicom-study-received` (docs/contract.md, "Images received" event).
 *
 * `emit` is the one way an event leaves dicom-server. The Orthanc follower
 * (follower.ts) calls it with `source: "modality"`; the import slice calls it
 * with `source: "import"` and its `importId` once a commit has moved the studies
 * out of quarantine (a typed hook: a `StudyDraft` built from the import's own
 * data, no Orthanc read).
 *
 * Delivery is at least once: the event is added to the queue under its
 * `eventId` (a repeat add keeps the first job), and only then is the study's
 * emitted count recorded. A crash in between replays the same emission with the
 * same `eventId`.
 */

const log = createLogger('dicom-server.events');

/** The producer side of the queue: the `add` of a `@softistx/redis` queue. */
export interface StudyEventQueue {
	add(data: StudyReceivedEvent, options: { id: string }): Promise<unknown>;
}

/** What an emission needs; the rest (`eventId`, `update`, `receivedAt`) is computed. */
export type StudyDraft = Omit<
	StudyReceivedEvent,
	'eventId' | 'update' | 'receivedAt'
>;

export type EmitResult = 'emitted' | 'unchanged';

export interface StudyEvents {
	/**
	 * Emits the study's event unless it was already emitted with this instance
	 * count (a study sent twice, a replay after a restart). `update` is true when
	 * an earlier emission exists. `discriminator` makes the `eventId` stable
	 * across a replay of the same emission (the change `Seq`, the import id).
	 */
	emit(draft: StudyDraft, discriminator: string): Promise<EmitResult>;
}

export function createStudyEvents(options: {
	readonly queue: StudyEventQueue;
	readonly state: EventsState;
	readonly now?: () => Date;
}): StudyEvents {
	const now = options.now ?? (() => new Date());
	return {
		async emit(draft, discriminator) {
			const previous = await options.state.getEmitted(draft.studyInstanceUid);
			if (previous === draft.instanceCount) return 'unchanged';
			const eventId = createHash('sha256')
				.update(
					[
						draft.source,
						draft.studyInstanceUid,
						draft.instanceCount,
						discriminator,
					].join('|'),
				)
				.digest('hex')
				.slice(0, 32);
			const event: StudyReceivedEvent = {
				...draft,
				eventId,
				update: previous !== null,
				receivedAt: now().toISOString(),
			};
			await options.queue.add(event, { id: eventId });
			await options.state.setEmitted(
				draft.studyInstanceUid,
				draft.instanceCount,
			);
			// Identifiers and counts only: the payload carries patient fields.
			log.info('study received', {
				eventId,
				studyInstanceUid: draft.studyInstanceUid,
				source: draft.source,
				update: event.update,
				instanceCount: draft.instanceCount,
			});
			return 'emitted';
		},
	};
}

interface OrthancStudy {
	MainDicomTags?: {
		StudyInstanceUID?: string;
		AccessionNumber?: string;
		StudyDate?: string;
		StudyDescription?: string;
	};
	PatientMainDicomTags?: {
		PatientID?: string;
		PatientName?: string;
		PatientBirthDate?: string;
		PatientSex?: string;
	};
}
interface OrthancSeries {
	MainDicomTags?: { Modality?: string };
	Instances?: string[];
}

/** `19800203` to `1980-02-03`; anything else (empty, a range, a partial date) is null. */
export function dicomDate(value: string | undefined): string | null {
	const match = /^(\d{4})(\d{2})(\d{2})$/.exec(value ?? '');
	return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

const text = (value: string | undefined) => (value ? value : null);

/**
 * Reads a stored study from Orthanc and builds its draft (`source:
 * "modality"`). Null when Orthanc no longer has it.
 */
export async function readStudyDraft(
	orthanc: OrthancClient,
	organizations: OrganizationResolver,
	orthancStudyId: string,
): Promise<StudyDraft | null> {
	try {
		const study = await orthanc.getJson<OrthancStudy>(
			`/studies/${encodeURIComponent(orthancStudyId)}`,
		);
		const series = await orthanc.getJson<OrthancSeries[]>(
			`/studies/${encodeURIComponent(orthancStudyId)}/series?expand`,
		);
		const main = study.MainDicomTags ?? {};
		const patient = study.PatientMainDicomTags ?? {};
		const studyInstanceUid = main.StudyInstanceUID;
		if (!studyInstanceUid) return null;
		const instanceCount = series.reduce(
			(total, one) => total + (one.Instances?.length ?? 0),
			0,
		);
		const modalities = [
			...new Set(
				series
					.map((one) => one.MainDicomTags?.Modality)
					.filter((value): value is string => Boolean(value)),
			),
		].sort();
		const accessionNumber = text(main.AccessionNumber);
		const firstInstance = series.find((one) => one.Instances?.length)
			?.Instances?.[0];
		const aeTitle = firstInstance
			? await sendingAeTitle(orthanc, firstInstance)
			: null;
		return {
			organizationId: await organizations.resolve({ accessionNumber, aeTitle }),
			studyInstanceUid,
			accessionNumber,
			source: 'modality',
			importId: null,
			dicomPatient: {
				id: text(patient.PatientID),
				name: text(patient.PatientName),
				birthDate: dicomDate(patient.PatientBirthDate),
				sex: text(patient.PatientSex),
			},
			modalities,
			studyDate: dicomDate(main.StudyDate),
			description: text(main.StudyDescription),
			seriesCount: series.length,
			instanceCount,
		};
	} catch (error) {
		if (error instanceof OrthancError && error.code === 'orthanc.not-found') {
			return null;
		}
		throw error;
	}
}

/** The AE title that sent an instance, from Orthanc's metadata; null when unknown. */
async function sendingAeTitle(
	orthanc: OrthancClient,
	instanceId: string,
): Promise<string | null> {
	try {
		const metadata = await orthanc.getJson<{ RemoteAET?: string }>(
			`/instances/${encodeURIComponent(instanceId)}/metadata?expand`,
		);
		return text(metadata.RemoteAET);
	} catch (error) {
		if (error instanceof OrthancError && error.code === 'orthanc.not-found') {
			return null;
		}
		throw error;
	}
}
