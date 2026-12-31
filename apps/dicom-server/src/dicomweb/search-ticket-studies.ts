import type { OrthancClient } from '../orthanc';
import type { TicketRecord } from '../tickets/tickets';
import { MAX_SEARCH_BYTES, readLimited } from './buffer';
import { BODY_DEADLINE_MS, type Exchange } from './exchange';
import { rewriteLinks } from './links';
import type { Target } from './paths';
import { sanitizeQido } from './query';
import type { StudyLookup } from './study-lookup';

interface TicketSearch {
	readonly orthanc: Pick<OrthancClient, 'stream'>;
	readonly studies: StudyLookup;
	readonly record: TicketRecord;
	readonly target: Extract<Target, { kind: 'qido' }>;
}

/**
 * A search over `studies`, `series` or `instances` with no study in the path:
 * one query per study of the ticket, each pinned to that study, merged.
 */
export async function searchTicketStudies(
	exchange: Exchange,
	search: TicketSearch,
) {
	let release: (() => void) | undefined;
	// Called before the first answer is read into memory.
	const hold = async () => {
		release ??= await exchange.hold(exchange.request.signal);
	};
	try {
		return await mergedSearch(exchange, search, hold);
	} finally {
		release?.();
	}
}

async function mergedSearch(
	exchange: Exchange,
	{ orthanc, studies, record, target }: TicketSearch,
	hold: () => Promise<void>,
) {
	const { request, reply, set, fail, timeoutMs } = exchange;
	const done = (status: number, bytes: number) =>
		exchange.done(status, bytes, 'complete');
	const refused = (status: 409 | 502) => exchange.done(status, 0, 'error');
	const query = sanitizeQido(new URL(request.url).searchParams);
	if (!query.ok) return fail(400, 'dicomweb.bad-query');
	const wanted = new Set(query.studies);
	const asked = record.studyInstanceUids.filter(
		(uid) => wanted.size === 0 || wanted.has(uid),
	);
	const merged: unknown[] = [];
	let total = 0;
	for (const study of asked) {
		if ((await studies(study)).length > 1) {
			refused(409);
			return fail(409, 'study.ambiguous');
		}
		const params = new URLSearchParams(query.params);
		params.set('StudyInstanceUID', study);
		const upstream = await orthanc.stream(
			`${target.orthancPath}?${params.toString()}`,
			{
				headers: { accept: 'application/dicom+json' },
				signal: request.signal,
				...(timeoutMs ? { timeoutMs } : {}),
			},
		);
		if (upstream.status === 204 || upstream.status === 404) {
			await upstream.body?.cancel().catch(() => undefined);
			continue;
		}
		if (upstream.status !== 200) {
			await upstream.body?.cancel().catch(() => undefined);
			refused(502);
			return fail(502, 'dicomweb.upstream');
		}
		await hold();
		const text = await readLimited(upstream, timeoutMs ?? BODY_DEADLINE_MS);
		if (text === undefined) {
			refused(502);
			return fail(502, 'dicomweb.upstream');
		}
		let items: unknown;
		try {
			items = JSON.parse(text);
		} catch {
			items = undefined;
		}
		total += text.length;
		if (!Array.isArray(items) || total > MAX_SEARCH_BYTES) {
			refused(502);
			return fail(502, 'dicomweb.upstream');
		}
		merged.push(...items);
	}
	if (!rewriteLinks(merged)) {
		refused(502);
		return fail(502, 'dicomweb.upstream');
	}
	const page = merged.slice(
		query.offset,
		query.limit === undefined ? undefined : query.offset + query.limit,
	);
	set.headers.set('cache-control', 'private, no-store');
	if (page.length === 0) {
		done(204, 0);
		return reply(204);
	}
	const body = JSON.stringify(page);
	done(200, Buffer.byteLength(body));
	return reply(200, body, {
		headers: { 'content-type': 'application/dicom+json' },
	});
}
