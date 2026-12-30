import { relayAnswer } from './relay-answer';
import { failure } from './relay-failure';
import { SEGMENT, UPSTREAM_PREFIX } from './relay-links';
import { checkRelayRequest, type RelayRequest } from './relay-request';

/**
 * The BFF relay of docs/contract.md ("DICOMweb through the app's relay").
 *
 * A route of the consuming app's web back end checks the user's session, then
 * hands the `Request` to the relay. The relay reads `X-Dicom-Ticket`, forwards
 * a GET to `dicom-server /v1/dicomweb/*` with `Authorization: DicomTicket`,
 * and streams the answer back. It speaks the Fetch API only, so it mounts in a
 * React Router resource route, a Hono handler or a plain `Bun.serve`.
 *
 * It is not an open proxy: the destination is the configured `baseUrl` plus
 * `/v1/dicomweb/`, the path after the mount prefix is checked segment by
 * segment (no dot segment, no encoded character), only GET passes, and
 * only `Accept`, `Range` and the ticket go upstream: never a cookie nor any
 * other header of the browser. Nothing here logs, and no error message holds
 * the ticket.
 */

export interface DicomRelayOptions {
	/** The dicom-server origin, without `/v1`. */
	readonly baseUrl: string;
	/**
	 * The path the relay is mounted at in the app, for example `/api/dicom`.
	 * The viewer's DICOMweb root is this path; links in metadata are rewritten
	 * to it, so the browser only sees the app's own origin.
	 */
	readonly mountPrefix: string;
	readonly fetch?: typeof fetch;
	/** Longest wait for dicom-server to start answering. Default 30 s. */
	readonly timeoutMs?: number;
}

export type DicomRelay = (request: Request) => Promise<Response>;

const DEFAULT_TIMEOUT_MS = 30_000;

function normalisePrefix(prefix: string): string {
	const trimmed = prefix.replace(/\/+$/, '');
	if (
		!trimmed.startsWith('/') ||
		trimmed.startsWith('//') ||
		!trimmed
			.split('/')
			.slice(1)
			.every((part) => SEGMENT.test(part))
	)
		throw new TypeError(
			'createDicomRelay: mountPrefix must be an absolute path such as "/api/dicom".',
		);
	return trimmed;
}

interface RelayTarget {
	readonly fetch: typeof fetch;
	readonly base: string;
	readonly timeoutMs: number;
}

/** Sends the checked request to dicom-server; the caller's abort stays wired until `release`. */
async function askUpstream(
	{ fetch: fetchImpl, base, timeoutMs }: RelayTarget,
	request: Request,
	{ rest, search, headers }: RelayRequest,
): Promise<{ upstream: Response; release: () => void } | Response> {
	const controller = new AbortController();
	const onAbort = () => controller.abort();
	if (request.signal.aborted) controller.abort();
	request.signal.addEventListener('abort', onAbort, { once: true });
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		controller.abort();
	}, timeoutMs);

	try {
		const upstream = await fetchImpl(
			`${base}${UPSTREAM_PREFIX}${rest}${search}`,
			{
				method: request.method,
				headers,
				redirect: 'manual',
				signal: controller.signal,
			},
		);
		return {
			upstream,
			release: () => request.signal.removeEventListener('abort', onAbort),
		};
	} catch {
		return failure(
			timedOut ? 504 : 502,
			timedOut ? 'dicomweb.timeout' : 'dicomweb.upstream',
		);
	} finally {
		clearTimeout(timer);
		// The body keeps streaming after the headers: the caller's abort still stops it.
	}
}

export function createDicomRelay(options: DicomRelayOptions): DicomRelay {
	const base = options.baseUrl.replace(/\/+$/, '');
	try {
		const url = new URL(base);
		if (url.protocol !== 'http:' && url.protocol !== 'https:')
			throw new Error();
	} catch {
		throw new TypeError('createDicomRelay: baseUrl must be an http(s) URL.');
	}
	const mount = normalisePrefix(options.mountPrefix);
	const fetchImpl = options.fetch ?? fetch;
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const target: RelayTarget = { fetch: fetchImpl, base, timeoutMs };

	return async (request) => {
		const checked = checkRelayRequest(request, mount);
		if (checked instanceof Response) return checked;
		const answer = await askUpstream(target, request, checked);
		if (answer instanceof Response) return answer;
		return relayAnswer(answer.upstream, mount, answer.release);
	};
}
