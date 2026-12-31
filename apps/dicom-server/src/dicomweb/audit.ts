import { createLogger } from '@softistx/telemetry';
import type { TicketRecord } from '../tickets/tickets';

/**
 * One line per DICOMweb call served: who (the ticket's id and subject, never
 * the ticket itself), which study, which path and how many bytes. Nothing
 * from the image, no query string (it may carry a patient name) and no DICOM
 * attribute is ever put in it.
 */
export interface AuditEntry {
	readonly ticketId: string;
	readonly organizationId: string;
	readonly subject: { readonly kind: 'staff' | 'patient'; readonly id: string };
	/** The study the path names; undefined for a search over the ticket's studies. */
	readonly study: string | undefined;
	readonly method: string;
	/** The validated path after `/v1/dicomweb/`, rebuilt from its parsed segments. */
	readonly path: string;
	readonly status: number;
	/** Bytes sent to the caller. */
	readonly bytes: number;
	readonly outcome: 'complete' | 'aborted' | 'error';
	readonly durationMs: number;
}

export type AuditSink = (entry: AuditEntry) => void;

const log = createLogger('dicom-server.audit');

export const logAudit: AuditSink = (entry) => {
	log.info('dicomweb', { ...entry });
};

/** The audit line of one request, written when its outcome is known. */
export function auditRequest(
	audit: AuditSink,
	request: {
		readonly record: TicketRecord;
		readonly study: string | undefined;
		readonly path: string;
		/** `performance.now()` when the request came in. */
		readonly started: number;
	},
) {
	const { record } = request;
	return (status: number, bytes: number, outcome: AuditEntry['outcome']) =>
		audit({
			ticketId: record.ticketId,
			organizationId: record.organizationId,
			subject: record.subject,
			study: request.study,
			method: 'GET',
			path: request.path,
			status,
			bytes,
			outcome,
			durationMs: Math.round(performance.now() - request.started),
		});
}
