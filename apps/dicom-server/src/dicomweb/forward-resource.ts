import type { Htj2kServer } from '../htj2k/serve';
import type { OrthancClient, OrthancLookupHit } from '../orthanc';
import type { Exchange } from './exchange';
import type { ForwardedHeaders } from './forwarded-headers';
import { metered } from './metered';
import type { Target } from './paths';
import { answerUpstream } from './upstream-answer';
import {
	archiveRequest,
	resourceRequest,
	streamUpstream,
} from './upstream-request';

interface Resource {
	readonly target: Target;
	/** The studies Orthanc holds under the target's UID. */
	readonly found: readonly OrthancLookupHit[];
	readonly headers: ForwardedHeaders;
}

interface Sources {
	readonly orthanc: Pick<OrthancClient, 'stream'>;
	readonly htj2k?: Htj2kServer;
}

/** Serves one resource of a study: the stored HTJ2K frame, or what Orthanc answers. */
export async function forwardResource(
	exchange: Exchange,
	sources: Sources,
	{ target, found, headers }: Resource,
) {
	const { request, fail, timeoutMs } = exchange;
	const upstreamPath =
		target.kind === 'archive'
			? archiveRequest(found, headers)
			: resourceRequest(request, target, headers);
	if ('refused' in upstreamPath) return fail(...upstreamPath.refused);
	const { path } = upstreamPath;

	if (sources.htj2k && target.kind === 'wado' && !headers.range) {
		const stored = await sources.htj2k.serve({
			orthancPath: path,
			accept: headers.accept ?? null,
		});
		if (stored) return answerStored(exchange, stored);
	}

	const upstream = await streamUpstream(sources.orthanc, path, headers, {
		signal: request.signal,
		timeoutMs,
	});
	return answerUpstream(exchange, target, upstream);
}

function answerStored(
	{ reply, set, done }: Exchange,
	stored: NonNullable<Awaited<ReturnType<Htj2kServer['serve']>>>,
) {
	set.headers.set('cache-control', 'private, no-store');
	set.headers.set('x-content-type-options', 'nosniff');
	set.headers.set('content-type', stored.contentType);
	return reply(
		200,
		metered(stored.body, (bytes, outcome) => done(200, bytes, outcome)),
	);
}
