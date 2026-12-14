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

const UPSTREAM_PREFIX = '/v1/dicomweb/';
const DEFAULT_TIMEOUT_MS = 30_000;
/** Metadata is held in memory to rewrite its links: bounded, it is never pixel data. */
const MAX_REWRITE_BYTES = 32 * 1024 * 1024;
const MAX_REWRITE_DEPTH = 32;
const TICKET = /^[A-Za-z0-9._~-]{1,256}$/;
const SEGMENT = /^[0-9A-Za-z._,-]+$/;
const MAX_REST_LENGTH = 1024;
const MAX_QUERY_LENGTH = 2048;
// biome-ignore lint/suspicious/noControlCharactersInRegex: header values never carry them
const CONTROL = /[\u0000-\u001f\u007f]/;

/** What passes back to the browser: the representation, never a cookie or a server banner. */
const PASSED = [
	'content-type',
	'content-length',
	'content-range',
	'accept-ranges',
	'content-disposition',
	'www-authenticate',
	'allow',
] as const;

const messages = {
	'ticket.missing': 'An X-Dicom-Ticket header is required.',
	'dicomweb.not-found': 'No such DICOMweb resource.',
	'dicomweb.not-served': 'Only reading is served here.',
	'dicomweb.bad-header': 'A request header is not valid.',
	'dicomweb.upstream': 'The imaging store did not answer correctly.',
	'dicomweb.timeout': 'The imaging store did not answer in time.',
} as const;
type Code = keyof typeof messages;

function failure(status: number, code: Code, extra?: HeadersInit): Response {
	const headers = new Headers(extra);
	headers.set('content-type', 'application/json');
	headers.set('cache-control', 'no-store');
	headers.set('x-content-type-options', 'nosniff');
	return new Response(JSON.stringify({ code, message: messages[code] }), {
		status,
		headers,
	});
}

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

	return async (request) => {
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

		const controller = new AbortController();
		const onAbort = () => controller.abort();
		if (request.signal.aborted) controller.abort();
		request.signal.addEventListener('abort', onAbort, { once: true });
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			controller.abort();
		}, timeoutMs);

		let upstream: Response;
		try {
			upstream = await fetchImpl(
				`${base}${UPSTREAM_PREFIX}${rest}${url.search}`,
				{
					method: request.method,
					headers,
					redirect: 'manual',
					signal: controller.signal,
				},
			);
		} catch {
			return failure(
				timedOut ? 504 : 502,
				timedOut ? 'dicomweb.timeout' : 'dicomweb.upstream',
			);
		} finally {
			clearTimeout(timer);
			// The body keeps streaming after the headers: the caller's abort still stops it.
		}

		if (upstream.status >= 300 && upstream.status < 400) {
			await upstream.body?.cancel().catch(() => undefined);
			return failure(502, 'dicomweb.upstream');
		}

		const out = new Headers();
		for (const name of PASSED) {
			const value = upstream.headers.get(name);
			if (value) out.set(name, value);
		}
		out.set('cache-control', 'private, no-store');
		out.set('x-content-type-options', 'nosniff');

		const type = upstream.headers.get('content-type') ?? '';
		if (upstream.status === 200 && upstream.body && /json/i.test(type)) {
			let json: unknown;
			try {
				const text = await readLimited(upstream.body);
				json = text === undefined ? undefined : JSON.parse(text);
			} catch {
				json = undefined;
			} finally {
				request.signal.removeEventListener('abort', onAbort);
			}
			if (json === undefined || !rewriteLinks(json, mount))
				return failure(502, 'dicomweb.upstream');
			const body = JSON.stringify(json);
			out.set(
				'content-length',
				String(new TextEncoder().encode(body).byteLength),
			);
			return new Response(body, {
				status: 200,
				headers: out,
			});
		}
		return new Response(upstream.body, {
			status: upstream.status,
			headers: out,
		});
	};
}

async function readLimited(
	body: ReadableStream<Uint8Array>,
): Promise<string | undefined> {
	const reader = body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > MAX_REWRITE_BYTES) {
			await reader.cancel().catch(() => undefined);
			return undefined;
		}
		chunks.push(value);
	}
	return Buffer.concat(chunks).toString('utf8');
}

/** `/v1/dicomweb/...` becomes `<mount>/...`; any other link is dropped. */
function mounted(link: string, mount: string): string | undefined {
	if (!link.startsWith(UPSTREAM_PREFIX)) return undefined;
	const rest = link.slice(UPSTREAM_PREFIX.length);
	if (
		!rest
			.split('/')
			.every((part) => SEGMENT.test(part) && part !== '.' && part !== '..')
	)
		return undefined;
	return `${mount}/${rest}`;
}

/** False when the value nests too deep to be walked: the caller refuses it. */
function rewriteLinks(value: unknown, mount: string, depth = 0): boolean {
	if (typeof value !== 'object' || value === null) return true;
	if (depth > MAX_REWRITE_DEPTH) return false;
	if (Array.isArray(value))
		return value.every((item) => rewriteLinks(item, mount, depth + 1));
	const record = value as Record<string, unknown>;
	if ('BulkDataURI' in record) {
		const link =
			typeof record['BulkDataURI'] === 'string'
				? mounted(record['BulkDataURI'], mount)
				: undefined;
		if (link) record['BulkDataURI'] = link;
		else delete record['BulkDataURI'];
	}
	const retrieve = record['00081190'];
	if (typeof retrieve === 'object' && retrieve !== null) {
		const element = retrieve as Record<string, unknown>;
		if (Array.isArray(element['Value'])) {
			const links = element['Value']
				.flatMap((item) =>
					typeof item === 'string' ? [mounted(item, mount)] : [],
				)
				.filter((item): item is string => item !== undefined);
			if (links.length > 0) element['Value'] = links;
			else delete element['Value'];
		}
	}
	return Object.entries(record).every(
		([key, child]) =>
			key === '00081190' || rewriteLinks(child, mount, depth + 1),
	);
}
