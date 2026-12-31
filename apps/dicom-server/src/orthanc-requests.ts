import type { OrthancConnection } from './orthanc-connection';
import { OrthancError, statusError, transportError } from './orthanc-error';

/** The only request headers the gateway lets through to Orthanc. */
export interface OrthancStreamHeaders {
	readonly accept?: string;
	readonly range?: string;
}

export async function requestJson<T>(
	{
		doFetch,
		base,
		authorization,
		timeoutMs: defaultTimeout,
	}: OrthancConnection,
	method: 'GET' | 'POST',
	path: string,
	body: unknown,
	timeoutMs: number | undefined,
): Promise<T> {
	const headers: Record<string, string> = {
		authorization,
		accept: 'application/json',
	};
	const init: RequestInit = {
		method,
		headers,
		signal: AbortSignal.timeout(timeoutMs ?? defaultTimeout),
		redirect: 'error',
	};
	if (body !== undefined) {
		headers['content-type'] = 'application/json';
		init.body = JSON.stringify(body);
	}
	let response: Response;
	try {
		response = await doFetch(`${base}${path}`, init);
	} catch (error) {
		throw transportError(error, path);
	}
	if (!response.ok) {
		await response.body?.cancel().catch(() => undefined);
		throw statusError(response.status, path);
	}
	try {
		return (await response.json()) as T;
	} catch (error) {
		throw new OrthancError(
			'orthanc.bad-response',
			`Orthanc sent a body that is not JSON (${path})`,
			{
				status: response.status,
				cause: error,
			},
		);
	}
}

export async function streamResource(
	{ doFetch, base, authorization, timeoutMs }: OrthancConnection,
	path: string,
	opts?: {
		headers?: OrthancStreamHeaders;
		signal?: AbortSignal;
		timeoutMs?: number;
	},
): Promise<Response> {
	const controller = new AbortController();
	const timer = setTimeout(
		() => controller.abort(new DOMException('timeout', 'TimeoutError')),
		opts?.timeoutMs ?? timeoutMs,
	);
	const onAbort = () => controller.abort(opts?.signal?.reason);
	opts?.signal?.addEventListener('abort', onAbort, { once: true });
	try {
		return await doFetch(`${base}${path}`, {
			method: 'GET',
			headers: {
				...opts?.headers,
				authorization,
				'accept-encoding': 'identity',
			},
			signal: controller.signal,
			redirect: 'error',
			// The bytes pass as Orthanc sent them: no decoding, so no
			// content-length/content-encoding mismatch.
			decompress: false,
		} as RequestInit);
	} catch (error) {
		throw transportError(error, path);
	} finally {
		clearTimeout(timer);
	}
}
