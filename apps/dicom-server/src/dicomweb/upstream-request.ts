import type { OrthancClient, OrthancLookupHit } from '../orthanc';
import type { ForwardedHeaders } from './forwarded-headers';
import { carriesLinks, type Target } from './paths';
import { sanitizeQido } from './query';
import type { Refusal } from './refusals';

export type UpstreamPath =
	{ readonly path: string } | { readonly refused: Refusal };

/** The zip of the one study that holds the UID; `headers` are made to fit it. */
export function archiveRequest(
	found: readonly OrthancLookupHit[],
	headers: ForwardedHeaders,
): UpstreamPath {
	const hit = found[0];
	if (!hit || !/^[0-9a-f-]{20,64}$/.test(hit.ID))
		return { refused: [404, 'study.not-found'] };
	delete headers.accept;
	delete headers.range; // a zip is generated whole
	return { path: `/studies/${hit.ID}/media` };
}

/** A search or a retrieve within a study; `headers` are made to fit it. */
export function resourceRequest(
	request: Request,
	target: Exclude<Target, { kind: 'archive' }>,
	headers: ForwardedHeaders,
): UpstreamPath {
	let path = target.orthancPath;
	if (carriesLinks(target)) delete headers.range; // rewritten whole
	if (target.kind === 'qido') {
		const query = sanitizeQido(new URL(request.url).searchParams);
		if (!query.ok) return { refused: [400, 'dicomweb.bad-query'] };
		const search = new URLSearchParams(query.params);
		if (query.limit !== undefined) search.set('limit', String(query.limit));
		if (query.offset) search.set('offset', String(query.offset));
		const text = search.toString();
		if (text) path += `?${text}`;
		headers.accept = request.headers.get('accept') || 'application/dicom+json';
	}
	return { path };
}

/** Orthanc's answer, asked again for what it serves when it cannot produce the representation. */
export async function streamUpstream(
	orthanc: Pick<OrthancClient, 'stream'>,
	path: string,
	headers: ForwardedHeaders,
	{ signal, timeoutMs }: { signal: AbortSignal; timeoutMs: number | undefined },
): Promise<Response> {
	const upstream = await orthanc.stream(path, {
		headers,
		signal,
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
		return orthanc.stream(path, {
			headers: {
				...headers,
				accept: headers.accept
					.replace(/image\/jphc/gi, 'application/octet-stream')
					.replace(/transfer-syntax=[^;,\s]+/gi, 'transfer-syntax=*'),
			},
			signal,
			...(timeoutMs ? { timeoutMs } : {}),
		});
	}
	return upstream;
}
