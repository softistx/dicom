import { rewritten } from './buffer';
import { BODY_DEADLINE_MS, type Exchange } from './exchange';
import { metered } from './metered';
import { carriesLinks, type Target } from './paths';
import { upstreamFailure } from './refusals';

/** What passes from Orthanc to the caller: the representation, never a server or a cookie. */
const PASSED = [
	'content-type',
	'content-length',
	'content-range',
	'accept-ranges',
] as const;

/** Orthanc's answer for the target, as the caller gets it. */
export async function answerUpstream(
	exchange: Exchange,
	target: Target,
	upstream: Response,
) {
	const { reply, set, fail, done } = exchange;
	const failure = upstreamFailure(upstream.status);
	if (failure) {
		await upstream.body?.cancel().catch(() => undefined);
		done(failure[0], 0, 'error');
		return fail(failure[0], failure[1]);
	}

	set.headers.set('cache-control', 'private, no-store');
	set.headers.set('x-content-type-options', 'nosniff');
	if (carriesLinks(target) && upstream.status === 200)
		return answerRewritten(exchange, upstream);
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
		done(upstream.status, 0, 'complete');
		return reply(204);
	}
	return reply(
		upstream.status as 200 | 206,
		metered(upstream.body, (bytes, outcome) =>
			done(upstream.status, bytes, outcome),
		),
	);
}

/** Never stream a link-carrying answer that was not rewritten. */
async function answerRewritten(exchange: Exchange, upstream: Response) {
	const { request, reply, fail, done, timeoutMs } = exchange;
	if (
		!upstream.body ||
		!/json/i.test(upstream.headers.get('content-type') ?? '')
	) {
		await upstream.body?.cancel().catch(() => undefined);
		done(502, 0, 'error');
		return fail(502, 'dicomweb.upstream');
	}
	// Metadata only (bounded): its retrieve links leave Orthanc's origin.
	const release = await exchange.hold(request.signal);
	const body = await rewritten(upstream, timeoutMs ?? BODY_DEADLINE_MS).finally(
		release,
	);
	if (body === undefined) {
		done(502, 0, 'error');
		return fail(502, 'dicomweb.upstream');
	}
	done(200, Buffer.byteLength(body), 'complete');
	return reply(200, body, {
		headers: {
			'content-type':
				upstream.headers.get('content-type') ?? 'application/dicom+json',
		},
	});
}
