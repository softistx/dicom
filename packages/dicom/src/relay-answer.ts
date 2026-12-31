import { failure } from './relay-failure';
import { readLimited, rewriteLinks } from './relay-links';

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

/**
 * The browser's answer for dicom-server's: links rewritten in JSON, anything
 * else streamed. `release` detaches the caller's abort once the body is read.
 */
export async function relayAnswer(
	upstream: Response,
	mount: string,
	release: () => void,
): Promise<Response> {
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
			release();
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
}
