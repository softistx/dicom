import { createLogger } from '@softistx/telemetry';
import type { TicketRecord, TicketService } from '../tickets/tickets';
import { parseDicomwebPath, pathOf, type Target } from './paths';
import type { Refusal } from './refusals';

const log = createLogger('dicom-server.dicomweb');

const PREFIX = '/v1/dicomweb/';
const SCHEME = /^DicomTicket[ ]+([A-Za-z0-9._~-]{1,256})$/i;

export type Access =
	| { readonly refused: Refusal }
	| {
			readonly record: TicketRecord;
			/** Undefined for a path that is not served. */
			readonly target: Target | undefined;
	  };

/** The request's ticket, checked against what its path names. */
export async function ticketAccess(
	request: Request,
	tickets: TicketService,
): Promise<Access> {
	const match = SCHEME.exec(request.headers.get('authorization') ?? '');
	if (!match?.[1]) return { refused: [401, 'ticket.missing'] };
	const rawPath = new URL(request.url).pathname;
	const target = rawPath.startsWith(PREFIX)
		? parseDicomwebPath(rawPath.slice(PREFIX.length))
		: undefined;

	const verification = await tickets.verify(match[1], {
		scope: target?.kind === 'archive' ? 'download' : 'view',
		...(target?.study ? { studyInstanceUid: target.study } : {}),
	});
	if (!verification.ok) {
		// The id is the part before the dot; the secret is never logged.
		log.warn('denied', {
			code: verification.code,
			ticketId: match[1].split('.')[0]?.slice(0, 40),
			method: request.method,
			...(target ? { study: target.study, path: pathOf(target) } : {}),
		});
		return { refused: [verification.status, verification.code] };
	}
	return { record: verification.record, target };
}
