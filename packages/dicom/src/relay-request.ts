import { failure } from './relay-failure';
import { SEGMENT } from './relay-links';

const TICKET = /^[A-Za-z0-9._~-]{1,256}$/;
const MAX_REST_LENGTH = 1024;
const MAX_QUERY_LENGTH = 2048;
// biome-ignore lint/suspicious/noControlCharactersInRegex: header values never carry them
const CONTROL = /[\u0000-\u001f\u007f]/;

export interface RelayRequest {
	/** The path after the mount prefix, checked segment by segment. */
	readonly rest: string;
	readonly search: string;
	/** Everything that goes upstream. */
	readonly headers: Record<string, string>;
}

/** What to forward, or the refusal to answer with. */
export function checkRelayRequest(
	request: Request,
	mount: string,
): RelayRequest | Response {
	if (request.method !== 'GET')
		return failure(405, 'dicomweb.not-served', { allow: 'GET' });

	const ticket = request.headers.get('x-dicom-ticket');
	if (ticket === null || ticket === '') return failure(401, 'ticket.missing');
	if (!TICKET.test(ticket)) return failure(400, 'dicomweb.bad-header');

	const url = new URL(request.url);
	if (!url.pathname.startsWith(`${mount}/`))
		return failure(404, 'dicomweb.not-found');
	const rest = url.pathname.slice(mount.length + 1);
	if (rest.length === 0 || rest.length > MAX_REST_LENGTH)
		return failure(404, 'dicomweb.not-found');
	for (const part of rest.split('/'))
		if (!SEGMENT.test(part) || part === '.' || part === '..')
			return failure(404, 'dicomweb.not-found');
	if (url.search.length > MAX_QUERY_LENGTH)
		return failure(400, 'dicomweb.bad-header');

	const headers: Record<string, string> = {
		authorization: `DicomTicket ${ticket}`,
		'accept-encoding': 'identity',
	};
	for (const name of ['accept', 'range'] as const) {
		const value = request.headers.get(name);
		if (value === null) continue;
		if (value.length > 512 || CONTROL.test(value))
			return failure(400, 'dicomweb.bad-header');
		headers[name] = value;
	}

	return { rest, search: url.search, headers };
}
