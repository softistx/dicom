import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
	type Answer,
	type ImportContext,
	recordTtlSeconds,
	refuse,
} from './context';
import { mintUploadTicket } from './upload-ticket';

const createRequest = z.object({
	organizationId: z.string().min(1).max(256),
	subject: z.string().min(1).max(256),
});

/** `POST /v1/imports`: a new import and the ticket its upload presents. */
export async function createImport(
	context: ImportContext,
	input: unknown,
	clientId: string,
): Promise<Answer> {
	const { store, settings } = context;
	const parsed = createRequest.safeParse(input);
	if (!parsed.success) return refuse(400, 'import.request');
	const importId = randomUUID();
	const { ticket, ticketHash } = mintUploadTicket(importId);
	const now = context.now();
	const expiresAt = now + settings.ticketTtlSeconds * 1000;
	await store.put(
		{
			importId,
			organizationId: parsed.data.organizationId,
			clientId,
			subject: parsed.data.subject,
			ticketHash,
			ticketExpiresAt: expiresAt,
			createdAt: now,
			phaseAt: now,
			phase: 'created',
			studies: [],
			skipped: null,
			errors: [],
			result: null,
		},
		recordTtlSeconds(settings),
	);
	return {
		status: 201,
		body: {
			importId,
			uploadTicket: ticket,
			expiresAt: new Date(expiresAt).toISOString(),
			maxBytes: settings.maxBytes,
			maxFiles: settings.maxFiles,
		},
	};
}
