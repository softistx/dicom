import { z } from 'zod';

const nullableString = z.string().nullable();
const issue = z.object({
	code: z.string(),
	message: z.string(),
	studyInstanceUid: z.string().optional(),
});
const skipCounts = z.object({
	notDicom: z.number(),
	dicomdir: z.number(),
	unsupported: z.number(),
	unsafeName: z.number(),
	symlink: z.number(),
	encrypted: z.number(),
	oversized: z.number(),
	duplicate: z.number(),
	corrupt: z.number(),
});
const study = z.object({
	studyInstanceUid: z.string(),
	dicomPatient: z.object({
		id: nullableString,
		name: nullableString,
		birthDate: nullableString,
		sex: nullableString,
	}),
	studyDate: nullableString,
	modalities: z.array(z.string()),
	description: nullableString,
	instanceCount: z.number(),
});

export const importRecord = z.object({
	importId: z.string(),
	organizationId: z.string(),
	/**
	 * The machine client that created the import: only it may read, commit or
	 * delete it. Absent on a record written before 1.2: no caller owns it.
	 */
	clientId: z.string().optional(),
	subject: z.string(),
	/** SHA-256 of the upload ticket's secret. */
	ticketHash: z.string(),
	ticketExpiresAt: z.number(),
	createdAt: z.number(),
	/** When the phase last changed (a stale `committing` can be retried). */
	phaseAt: z.number(),
	phase: z.enum([
		'created',
		'uploading',
		'parsed',
		'failed',
		'committing',
		'committed',
	]),
	studies: z.array(study),
	skipped: skipCounts.nullable(),
	errors: z.array(issue),
	/** What the commit answered, kept so a retry after a lost response gets the same answer. */
	result: z
		.object({
			studies: z.array(
				z.object({
					studyInstanceUid: z.string(),
					/** Set when the study was stored under new UIDs. */
					originalStudyInstanceUid: z.string().optional(),
					instanceCount: z.number(),
					event: z.enum(['emitted', 'unchanged']),
				}),
			),
		})
		.nullable(),
});
export type ImportRecord = z.infer<typeof importRecord>;
