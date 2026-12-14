/**
 * The internal client of Orthanc's REST API. Orthanc answers on the stack's
 * internal network only; this is the one place that talks to it. Every call
 * has a timeout and every failure is an `OrthancError` with a stable code, so
 * a route maps it to its own answer and never leaks Orthanc's text.
 */

export type OrthancErrorCode =
	| 'orthanc.unreachable'
	| 'orthanc.timeout'
	| 'orthanc.unauthorized'
	| 'orthanc.not-found'
	| 'orthanc.rejected'
	| 'orthanc.failed'
	| 'orthanc.bad-response';

export class OrthancError extends Error {
	readonly code: OrthancErrorCode;
	/** Orthanc's HTTP status, when it answered. */
	readonly status: number | undefined;

	constructor(
		code: OrthancErrorCode,
		message: string,
		options?: { status?: number; cause?: unknown },
	) {
		super(
			message,
			options?.cause === undefined ? undefined : { cause: options.cause },
		);
		this.name = 'OrthancError';
		this.code = code;
		this.status = options?.status;
	}
}

export interface OrthancOptions {
	readonly url: string;
	readonly user: string;
	readonly password: string;
	readonly timeoutMs: number;
	/** Replaced in specs. */
	readonly fetch?: typeof fetch;
}

export interface OrthancClient {
	/** A JSON GET; `path` starts with `/`. */
	getJson<T = unknown>(
		path: string,
		options?: { timeoutMs?: number },
	): Promise<T>;
	/** A JSON POST (Orthanc's `/tools/find` and the like). */
	postJson<T = unknown>(
		path: string,
		body: unknown,
		options?: { timeoutMs?: number },
	): Promise<T>;
	/** `GET /system`: throws an `OrthancError` when Orthanc is unreachable or refuses the account. */
	ping(options?: { timeoutMs?: number }): Promise<void>;
}

function statusError(status: number, path: string): OrthancError {
	if (status === 401 || status === 403) {
		return new OrthancError(
			'orthanc.unauthorized',
			`Orthanc refused the REST account (${status})`,
			{ status },
		);
	}
	if (status === 404) {
		return new OrthancError('orthanc.not-found', `Orthanc has no ${path}`, {
			status,
		});
	}
	if (status >= 400 && status < 500) {
		return new OrthancError(
			'orthanc.rejected',
			`Orthanc rejected ${path} (${status})`,
			{ status },
		);
	}
	return new OrthancError(
		'orthanc.failed',
		`Orthanc failed on ${path} (${status})`,
		{ status },
	);
}

export function createOrthancClient(options: OrthancOptions): OrthancClient {
	const doFetch = options.fetch ?? fetch;
	const base = options.url.replace(/\/+$/, '');
	const authorization = `Basic ${Buffer.from(`${options.user}:${options.password}`).toString('base64')}`;

	async function request<T>(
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
			signal: AbortSignal.timeout(timeoutMs ?? options.timeoutMs),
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
			if (
				error instanceof DOMException &&
				(error.name === 'TimeoutError' || error.name === 'AbortError')
			) {
				throw new OrthancError(
					'orthanc.timeout',
					`Orthanc did not answer ${path} in time`,
					{ cause: error },
				);
			}
			throw new OrthancError(
				'orthanc.unreachable',
				`Orthanc is unreachable (${path})`,
				{ cause: error },
			);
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

	return {
		getJson: (path, opts) => request('GET', path, undefined, opts?.timeoutMs),
		postJson: (path, body, opts) =>
			request('POST', path, body, opts?.timeoutMs),
		async ping(opts) {
			await request('GET', '/system', undefined, opts?.timeoutMs);
		},
	};
}
