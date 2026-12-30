import { OrthancError } from '../orthanc';
import type { Exchange } from './exchange';

const messages = {
	'ticket.missing': 'An Authorization: DicomTicket header is required.',
	'ticket.invalid': 'The ticket is not valid.',
	'ticket.expired': 'The ticket has expired.',
	'ticket.revoked': 'The ticket was revoked.',
	'ticket.scope': 'The ticket does not allow this study or this operation.',
	'dicomweb.not-found': 'No such DICOMweb resource.',
	'dicomweb.not-served':
		'Only reading is served here: STOW-RS and deletion are not available.',
	'dicomweb.bad-query': 'The query is not valid.',
	'dicomweb.bad-header': 'A request header is not valid.',
	'dicomweb.not-acceptable': 'The requested representation is not available.',
	'dicomweb.range': 'The requested range cannot be served.',
	'dicomweb.rejected': 'The request was rejected.',
	'dicomweb.upstream': 'The imaging store did not answer correctly.',
	'dicomweb.timeout': 'The imaging store did not answer in time.',
	'study.not-found': 'No such study.',
	'study.ambiguous': 'More than one study holds this UID; it cannot be served.',
} as const;
export type Code = keyof typeof messages;
export type ErrorStatus =
	400 | 401 | 403 | 404 | 405 | 406 | 409 | 416 | 502 | 504;

/** Why a request is not served: its status and its code. */
export type Refusal = readonly [ErrorStatus, Code];

/** The gateway's one error answer, never cached. */
export function refuse(
	{ reply, set }: Pick<Exchange, 'reply' | 'set'>,
	status: ErrorStatus,
	code: Code,
) {
	set.headers.set('cache-control', 'no-store');
	if (status === 401) set.headers.set('www-authenticate', 'DicomTicket');
	if (status === 405) set.headers.set('allow', 'GET');
	return reply(status, { code, message: messages[code] });
}

export function upstreamFailure(status: number): Refusal | undefined {
	if (status === 200 || status === 206 || status === 204) return undefined;
	if (status === 404) return [404, 'dicomweb.not-found'];
	if (status === 406) return [406, 'dicomweb.not-acceptable'];
	if (status === 416) return [416, 'dicomweb.range'];
	if (status >= 400 && status < 500 && status !== 401 && status !== 403)
		return [400, 'dicomweb.rejected'];
	return [502, 'dicomweb.upstream'];
}

/** The answer to a call Orthanc threw on; anything else is rethrown. */
export function answerThrown(exchange: Exchange, error: unknown) {
	const { done, fail } = exchange;
	if (exchange.request.signal.aborted) {
		// The client left: not an Orthanc timeout.
		done(499, 0, 'aborted');
		return fail(504, 'dicomweb.timeout');
	}
	if (error instanceof OrthancError) {
		done(error.code === 'orthanc.timeout' ? 504 : 502, 0, 'error');
		return error.code === 'orthanc.timeout'
			? fail(504, 'dicomweb.timeout')
			: fail(502, 'dicomweb.upstream');
	}
	throw error;
}
