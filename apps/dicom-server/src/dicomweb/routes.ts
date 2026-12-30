import { definePlugin } from '@softistx/alxia';
import { createLogger } from '@softistx/telemetry';
import type { Htj2kServer } from '../htj2k/serve';
import {
	type OrthancClient,
	OrthancError,
	type OrthancLookupHit,
} from '../orthanc';
import type { TicketRecord, TicketService } from '../tickets/tickets';
import { type AuditSink, logAudit } from './audit';
import { rewriteLinks } from './links';
import { ORTHANC_ROOT, parseDicomwebPath, type Target } from './paths';
import { sanitizeQido } from './query';

export interface DicomwebDeps {
	readonly tickets: TicketService;
	readonly orthanc: Pick<OrthancClient, 'stream' | 'lookup'>;
	readonly audit?: AuditSink;
	/** Longest wait for Orthanc to start answering (a zip of a large study takes a while). */
	readonly timeoutMs?: number;
	/** Serves a stored HTJ2K frame when the client asks for one and the study was transcoded. */
	readonly htj2k?: Htj2kServer;
}

const log = createLogger('dicom-server.dicomweb');

/** A search answer is held in memory to be merged: bounded, it is metadata only. */
const MAX_SEARCH_BYTES = 32 * 1024 * 1024;
const PREFIX = '/v1/dicomweb/';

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
type Code = keyof typeof messages;
type ErrorStatus = 400 | 401 | 403 | 404 | 405 | 406 | 409 | 416 | 502 | 504;

const SCHEME = /^DicomTicket[ ]+([A-Za-z0-9._~-]{1,256})$/i;
// biome-ignore lint/suspicious/noControlCharactersInRegex: header values never carry them
const CONTROL = /[\u0000-\u001f\u007f]/;
const RANGE = /^bytes=[0-9]*-[0-9]*(,[ ]?[0-9]*-[0-9]*){0,15}$/;

/** What passes from Orthanc to the caller: the representation, never a server or a cookie. */
const PASSED = [
	'content-type',
	'content-length',
	'content-range',
	'accept-ranges',
] as const;

export const dicomwebRoutes = (deps: DicomwebDeps) => {
	const audit = deps.audit ?? logAudit;
	const timeoutMs = deps.timeoutMs;
	const studies = studyLookup(deps.orthanc, timeoutMs);

	return definePlugin()((app) =>
		app.all('/*', async ({ request, reply, set }) => {
			const started = performance.now();
			const fail = (status: ErrorStatus, code: Code) => {
				set.headers.set('cache-control', 'no-store');
				if (status === 401) set.headers.set('www-authenticate', 'DicomTicket');
				if (status === 405) set.headers.set('allow', 'GET');
				return reply(status, { code, message: messages[code] });
			};

			const match = SCHEME.exec(request.headers.get('authorization') ?? '');
			if (!match?.[1]) return fail(401, 'ticket.missing');
			const rawPath = new URL(request.url).pathname;
			const target = rawPath.startsWith(PREFIX)
				? parseDicomwebPath(rawPath.slice(PREFIX.length))
				: undefined;

			const verification = await deps.tickets.verify(match[1], {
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
				return fail(verification.status, verification.code);
			}
			const record = verification.record;
			if (request.method !== 'GET') return fail(405, 'dicomweb.not-served');
			if (!target) return fail(404, 'dicomweb.not-found');

			const headers = forwardedHeaders(request);
			if (!headers) return fail(400, 'dicomweb.bad-header');
			const accepts = request.headers.get('accept');

			const done = (
				status: number,
				bytes: number,
				outcome: 'complete' | 'aborted' | 'error',
				path: string,
			) =>
				audit({
					ticketId: record.ticketId,
					organizationId: record.organizationId,
					subject: record.subject,
					study: target.study,
					method: 'GET',
					path,
					status,
					bytes,
					outcome,
					durationMs: Math.round(performance.now() - started),
				});
			const auditPath = pathOf(target);

			try {
				// Orthanc keys a study by (PatientID, UID): more than one holder is never served.
				let found: readonly OrthancLookupHit[] = [];
				if (target.study !== undefined) {
					found = await studies(target.study, { recent: isFrames(target) });
					if (found.length > 1) {
						done(409, 0, 'error', auditPath);
						return fail(409, 'study.ambiguous');
					}
				}
				if (target.kind === 'qido' && target.study === undefined)
					return await searchTicketStudies({
						deps,
						studies,
						timeoutMs,
						record,
						target,
						request,
						reply,
						set,
						fail,
						done: (status, bytes) => done(status, bytes, 'complete', auditPath),
					});

				let upstreamPath: string;
				if (target.kind === 'archive') {
					const hit = found[0];
					if (!hit || !/^[0-9a-f-]{20,64}$/.test(hit.ID))
						return fail(404, 'study.not-found');
					upstreamPath = `/studies/${hit.ID}/media`;
					delete headers.accept;
					delete headers.range; // a zip is generated whole
				} else {
					upstreamPath = target.orthancPath;
					if (carriesLinks(target)) delete headers.range; // rewritten whole
					if (target.kind === 'qido') {
						const query = sanitizeQido(new URL(request.url).searchParams);
						if (!query.ok) return fail(400, 'dicomweb.bad-query');
						const search = new URLSearchParams(query.params);
						if (query.limit !== undefined)
							search.set('limit', String(query.limit));
						if (query.offset) search.set('offset', String(query.offset));
						const text = search.toString();
						if (text) upstreamPath += `?${text}`;
						headers.accept = accepts || 'application/dicom+json';
					}
				}

				if (deps.htj2k && target.kind === 'wado' && !headers.range) {
					const stored = await deps.htj2k.serve({
						orthancPath: upstreamPath,
						accept: headers.accept ?? null,
					});
					if (stored) {
						set.headers.set('cache-control', 'private, no-store');
						set.headers.set('x-content-type-options', 'nosniff');
						set.headers.set('content-type', stored.contentType);
						done(200, stored.body.length, 'complete', auditPath);
						return reply(200, stored.body);
					}
				}

				let upstream = await deps.orthanc.stream(upstreamPath, {
					headers,
					signal: request.signal,
					...(timeoutMs ? { timeoutMs } : {}),
				});
				// A representation Orthanc cannot produce (it answers 406, 400 for an
				// image/jphc part, or 500 for HTJ2K): fall back to what it serves.
				if (
					(upstream.status === 406 ||
						upstream.status === 400 ||
						upstream.status === 500) &&
					headers.accept?.toLowerCase().includes('transfer-syntax=')
				) {
					await upstream.body?.cancel().catch(() => undefined);
					upstream = await deps.orthanc.stream(upstreamPath, {
						headers: {
							...headers,
							accept: headers.accept
								.replace(/image\/jphc/gi, 'application/octet-stream')
								.replace(/transfer-syntax=[^;,\s]+/gi, 'transfer-syntax=*'),
						},
						signal: request.signal,
						...(timeoutMs ? { timeoutMs } : {}),
					});
				}

				const failure = upstreamFailure(upstream.status);
				if (failure) {
					await upstream.body?.cancel().catch(() => undefined);
					done(failure[0], 0, 'error', auditPath);
					return fail(failure[0], failure[1]);
				}

				set.headers.set('cache-control', 'private, no-store');
				set.headers.set('x-content-type-options', 'nosniff');
				if (carriesLinks(target) && upstream.status === 200) {
					// Never stream a link-carrying answer that was not rewritten.
					if (
						!upstream.body ||
						!/json/i.test(upstream.headers.get('content-type') ?? '')
					) {
						await upstream.body?.cancel().catch(() => undefined);
						done(502, 0, 'error', auditPath);
						return fail(502, 'dicomweb.upstream');
					}
					// Metadata only (bounded): its retrieve links leave Orthanc's origin.
					const text = await readLimited(upstream);
					let json: unknown;
					try {
						json = text === undefined ? undefined : JSON.parse(text);
					} catch {
						json = undefined;
					}
					if (json === undefined || !rewriteLinks(json)) {
						done(502, 0, 'error', auditPath);
						return fail(502, 'dicomweb.upstream');
					}
					const body = JSON.stringify(json);
					done(200, Buffer.byteLength(body), 'complete', auditPath);
					return reply(200, body, {
						headers: {
							'content-type':
								upstream.headers.get('content-type') ??
								'application/dicom+json',
						},
					});
				}
				for (const name of PASSED) {
					const value = upstream.headers.get(name);
					if (value) set.headers.set(name, value);
				}
				if (target.kind === 'archive') {
					set.headers.set('content-type', 'application/zip');
					set.headers.set(
						'content-disposition',
						`attachment; filename="study-${target.study}.zip"`,
					);
				}
				if (upstream.status === 204 || !upstream.body) {
					done(upstream.status, 0, 'complete', auditPath);
					return reply(204);
				}
				return reply(
					upstream.status as 200 | 206,
					metered(upstream.body, (bytes, outcome) =>
						done(upstream.status, bytes, outcome, auditPath),
					),
				);
			} catch (error) {
				if (request.signal.aborted) {
					// The client left: not an Orthanc timeout.
					done(499, 0, 'aborted', auditPath);
					return fail(504, 'dicomweb.timeout');
				}
				if (error instanceof OrthancError) {
					done(
						error.code === 'orthanc.timeout' ? 504 : 502,
						0,
						'error',
						auditPath,
					);
					return error.code === 'orthanc.timeout'
						? fail(504, 'dicomweb.timeout')
						: fail(502, 'dicomweb.upstream');
				}
				throw error;
			}
		}),
	);
};

/**
 * The Study hits Orthanc holds for a UID. They are asked again on every request,
 * except frames: a viewer's burst of them may reuse an answer up to one second
 * old, so that it costs one lookup, not one each. Anything older could keep
 * serving a UID that a second patient's study has just taken.
 */
function studyLookup(
	orthanc: Pick<OrthancClient, 'lookup'>,
	timeoutMs: number | undefined,
) {
	const TtlMs = 1000;
	const MaxEntries = 1000;
	const cache = new Map<
		string,
		{ readonly until: number; readonly hits: readonly OrthancLookupHit[] }
	>();
	return async (
		uid: string,
		options: { readonly recent?: boolean } = {},
	): Promise<readonly OrthancLookupHit[]> => {
		const now = Date.now();
		const cached = cache.get(uid);
		if (options.recent && cached && cached.until > now) return cached.hits;
		const hits = (
			await orthanc.lookup(uid, { ...(timeoutMs ? { timeoutMs } : {}) })
		).filter((entry) => entry.Type === 'Study');
		// An empty answer is never kept: a study stored a moment later must be found.
		if (hits.length === 0) cache.delete(uid);
		else {
			if (cache.size >= MaxEntries) cache.clear();
			cache.set(uid, { until: now + TtlMs, hits });
		}
		return hits;
	};
}

const isFrames = (target: Target): boolean =>
	target.kind === 'wado' && target.orthancPath.includes('/frames/');

/** Targets whose JSON answer holds retrieve links: searches and metadata. */
function carriesLinks(target: Target): boolean {
	return (
		target.kind === 'qido' ||
		(target.kind === 'wado' && target.orthancPath.endsWith('/metadata'))
	);
}

/** The audit path: rebuilt from the parsed target, never the request's text. */
function pathOf(target: Target): string {
	if (target.kind === 'archive') return `studies/${target.study}/archive`;
	return target.orthancPath.slice(ORTHANC_ROOT.length + 1);
}

interface ForwardedHeaders {
	accept?: string;
	range?: string;
}

/** The few request headers Orthanc gets, checked; undefined when one is malformed. */
function forwardedHeaders(request: Request): ForwardedHeaders | undefined {
	const headers: ForwardedHeaders = {};
	const accept = request.headers.get('accept');
	if (accept !== null) {
		if (accept.length > 512 || CONTROL.test(accept)) return undefined;
		headers.accept = accept;
	}
	const range = request.headers.get('range');
	if (range !== null) {
		if (range.length > 256 || !RANGE.test(range)) return undefined;
		headers.range = range;
	}
	return headers;
}

function upstreamFailure(status: number): [ErrorStatus, Code] | undefined {
	if (status === 200 || status === 206 || status === 204) return undefined;
	if (status === 404) return [404, 'dicomweb.not-found'];
	if (status === 406) return [406, 'dicomweb.not-acceptable'];
	if (status === 416) return [416, 'dicomweb.range'];
	if (status >= 400 && status < 500 && status !== 401 && status !== 403)
		return [400, 'dicomweb.rejected'];
	return [502, 'dicomweb.upstream'];
}

/** Streams a body through, counting its bytes; `finish` runs once, whichever way it ends. */
export function metered(
	body: ReadableStream<Uint8Array>,
	finish: (bytes: number, outcome: 'complete' | 'aborted' | 'error') => void,
): ReadableStream<Uint8Array> {
	const reader = body.getReader();
	let bytes = 0;
	let ended = false;
	const end = (outcome: 'complete' | 'aborted' | 'error') => {
		if (ended) return;
		ended = true;
		finish(bytes, outcome);
	};
	return new ReadableStream<Uint8Array>(
		{
			async pull(controller) {
				try {
					const { done, value } = await reader.read();
					if (done) {
						controller.close();
						end('complete');
						return;
					}
					bytes += value.byteLength;
					controller.enqueue(value);
				} catch (error) {
					end('error');
					controller.error(error);
				}
			},
			async cancel(reason) {
				end('aborted');
				await reader.cancel(reason).catch(() => undefined);
			},
		},
		{ highWaterMark: 0 },
	);
}

interface SearchContext {
	readonly deps: DicomwebDeps;
	readonly studies: (uid: string) => Promise<readonly OrthancLookupHit[]>;
	readonly timeoutMs: number | undefined;
	readonly record: TicketRecord;
	readonly target: Extract<Target, { kind: 'qido' }>;
	readonly request: Request;
	// biome-ignore lint/suspicious/noExplicitAny: the framework's reply and set, passed through
	readonly reply: any;
	// biome-ignore lint/suspicious/noExplicitAny: same
	readonly set: any;
	// biome-ignore lint/suspicious/noExplicitAny: same
	readonly fail: (status: ErrorStatus, code: Code) => any;
	readonly done: (status: number, bytes: number) => void;
}

/**
 * A search over `studies`, `series` or `instances` with no study in the path:
 * one query per study of the ticket, each pinned to that study, merged.
 */
async function searchTicketStudies(ctx: SearchContext) {
	const { request, record, target, deps } = ctx;
	const query = sanitizeQido(new URL(request.url).searchParams);
	if (!query.ok) return ctx.fail(400, 'dicomweb.bad-query');
	const wanted = new Set(query.studies);
	const studies = record.studyInstanceUids.filter(
		(uid) => wanted.size === 0 || wanted.has(uid),
	);
	const merged: unknown[] = [];
	let total = 0;
	for (const study of studies) {
		if ((await ctx.studies(study)).length > 1) {
			ctx.done(409, 0);
			return ctx.fail(409, 'study.ambiguous');
		}
		const search = new URLSearchParams(query.params);
		search.set('StudyInstanceUID', study);
		const upstream = await deps.orthanc.stream(
			`${target.orthancPath}?${search.toString()}`,
			{
				headers: { accept: 'application/dicom+json' },
				signal: request.signal,
				...(ctx.timeoutMs ? { timeoutMs: ctx.timeoutMs } : {}),
			},
		);
		if (upstream.status === 204 || upstream.status === 404) {
			await upstream.body?.cancel().catch(() => undefined);
			continue;
		}
		if (upstream.status !== 200) {
			await upstream.body?.cancel().catch(() => undefined);
			ctx.done(502, 0);
			return ctx.fail(502, 'dicomweb.upstream');
		}
		const text = await readLimited(upstream);
		if (text === undefined) {
			ctx.done(502, 0);
			return ctx.fail(502, 'dicomweb.upstream');
		}
		let items: unknown;
		try {
			items = JSON.parse(text);
		} catch {
			items = undefined;
		}
		total += text.length;
		if (!Array.isArray(items) || total > MAX_SEARCH_BYTES) {
			ctx.done(502, 0);
			return ctx.fail(502, 'dicomweb.upstream');
		}
		merged.push(...items);
	}
	if (!rewriteLinks(merged)) {
		ctx.done(502, 0);
		return ctx.fail(502, 'dicomweb.upstream');
	}
	const page = merged.slice(
		query.offset,
		query.limit === undefined ? undefined : query.offset + query.limit,
	);
	ctx.set.headers.set('cache-control', 'private, no-store');
	if (page.length === 0) {
		ctx.done(204, 0);
		return ctx.reply(204);
	}
	const body = JSON.stringify(page);
	ctx.done(200, Buffer.byteLength(body));
	return ctx.reply(200, body, {
		headers: { 'content-type': 'application/dicom+json' },
	});
}

async function readLimited(response: Response): Promise<string | undefined> {
	if (!response.body) return '';
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > MAX_SEARCH_BYTES) {
			await reader.cancel().catch(() => undefined);
			return undefined;
		}
		chunks.push(value);
	}
	return Buffer.concat(chunks).toString('utf8');
}
