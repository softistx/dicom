import { bindQueue, defineQueue } from '@softistx/redis';
import type { RedisClient } from 'bun';
import { z } from 'zod';
import { DOSE_REPORT_QUEUE } from '../../../../packages/dicom/src/dose';
import type { DoseEventQueue } from './dose-reports';

const nullableString = z.string().nullable();
const nullableNumber = z.number().finite().nullable();

/** The payload of `dicom-dose-report` (docs/contract.md); the consuming app defines the same queue by name. */
export const doseReportQueue = defineQueue({
	name: DOSE_REPORT_QUEUE,
	schema: z.object({
		eventId: z.string(),
		organizationId: nullableString,
		studyInstanceUid: z.string(),
		accessionNumber: nullableString,
		modality: nullableString,
		ctdiVolMaxMGy: nullableNumber,
		dlpTotalMGyCm: nullableNumber,
		dapTotalGyCm2: nullableNumber,
		fluoroscopyTimeSeconds: nullableNumber,
		irradiationEvents: z.array(
			z.object({
				uid: nullableString,
				acquisitionType: nullableString,
				ctdiVolMGy: nullableNumber,
				dlpMGyCm: nullableNumber,
				dapGyCm2: nullableNumber,
			}),
		),
		deviceSerial: nullableString,
		reportedAt: z.string(),
	}),
	attempts: 5,
	backoff: { base: '2s' },
	keepCompleted: { age: '1d', count: 10_000 },
});

export function bindDoseReportQueue(client: RedisClient): DoseEventQueue {
	return bindQueue(client, doseReportQueue);
}

/** The queue with its consumer side (`work`), for a spec or a tool reading the events. */
export function bindDoseReportConsumer(client: RedisClient) {
	return bindQueue(client, doseReportQueue);
}
