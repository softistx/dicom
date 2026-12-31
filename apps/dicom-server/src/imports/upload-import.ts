import {
	type Answer,
	type ImportContext,
	recordTtlSeconds,
	refuse,
} from './context';
import { ingestUpload } from './ingest-upload';
import type { ImportRecord } from './store';
import { holdsUploadTicket } from './upload-ticket';

export interface Upload {
	importId: string;
	authorization: string | null;
	body: ReadableStream<Uint8Array> | null;
	contentLength: number | null;
}

/** `PUT /v1/imports/{id}/content`: checks the ticket, takes the import and reads the archive. */
export async function uploadImport(
	context: ImportContext,
	{ importId, authorization, body, contentLength }: Upload,
): Promise<Answer> {
	const { store, locker, settings } = context;
	const record = await store.get(importId);
	// One answer for a missing import and a wrong ticket: no import id is confirmed.
	if (!holdsUploadTicket(authorization, importId, record))
		return refuse(401, 'import.ticket');
	if (context.now() > record.ticketExpiresAt)
		return refuse(401, 'import.ticket-expired');
	if (!body) return refuse(400, 'import.request');
	if (contentLength !== null && contentLength > settings.maxBytes)
		return refuse(413, 'import.too-large');
	const taken = await locker.run(importId, async () => {
		const current = await store.get(importId);
		if (current?.phase !== 'created') return undefined;
		const next: ImportRecord = {
			...current,
			phase: 'uploading',
			phaseAt: context.now(),
		};
		await store.put(next, recordTtlSeconds(settings));
		return next;
	});
	if (!taken) return refuse(409, 'import.state');
	return ingestUpload(context, taken, body);
}
