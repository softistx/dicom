import { bindQueue, defineQueue } from '@softistx/redis';
import type { RedisClient } from 'bun';
import { z } from 'zod';
import { STUDY_RECEIVED_QUEUE } from '../../../../packages/dicom/src/events';
import type { StudyEventQueue } from './study-events';

const nullableString = z.string().nullable();

/** The payload of `dicom-study-received` (docs/contract.md); the consuming app defines the same queue by name. */
export const studyReceivedQueue = defineQueue({
	name: STUDY_RECEIVED_QUEUE,
	schema: z.object({
		eventId: z.string(),
		organizationId: nullableString,
		studyInstanceUid: z.string(),
		accessionNumber: nullableString,
		update: z.boolean(),
		source: z.enum(['modality', 'import']),
		importId: nullableString,
		dicomPatient: z.object({
			id: nullableString,
			name: nullableString,
			birthDate: nullableString,
			sex: nullableString,
		}),
		modalities: z.array(z.string()),
		studyDate: nullableString,
		description: nullableString,
		seriesCount: z.number().int().min(0),
		instanceCount: z.number().int().min(0),
		receivedAt: z.string(),
	}),
	// Consumers deduplicate on `eventId`; the job keeps a day for a slow consumer.
	attempts: 5,
	backoff: { base: '2s' },
	keepCompleted: { age: '1d', count: 10_000 },
});

export function bindStudyReceivedQueue(client: RedisClient): StudyEventQueue {
	return bindQueue(client, studyReceivedQueue);
}

/** The queue with its consumer side (`work`), for a spec or a tool reading the events. */
export function bindStudyReceivedConsumer(client: RedisClient) {
	return bindQueue(client, studyReceivedQueue);
}
