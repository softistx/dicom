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

/** The only request headers the gateway lets through to Orthanc. */
export interface OrthancStreamHeaders {
	readonly accept?: string;
	readonly range?: string;
}

/** One hit of `POST /tools/lookup` (Orthanc's own field names). */
export interface OrthancLookupHit {
	// biome-ignore lint/style/useNamingConvention: Orthanc's JSON
	readonly ID: string;
	// biome-ignore lint/style/useNamingConvention: Orthanc's JSON
	readonly Type: string;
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
	/**
	 * A raw GET whose body is streamed, never buffered: the gateway's DICOMweb
	 * passthrough. `timeoutMs` bounds the wait for the response head only, the body
	 * then flows until it ends or `signal` aborts. Throws an `OrthancError` when
	 * Orthanc cannot be reached; an HTTP error status is returned as it is, for the
	 * caller to map (Orthanc's text never reaches a client).
	 */
	stream(
		path: string,
		options?: {
			headers?: OrthancStreamHeaders;
			signal?: AbortSignal;
			timeoutMs?: number;
		},
	): Promise<Response>;
	/** `POST /tools/lookup`: the Orthanc resources holding a DICOM UID. */
	lookup(
		uid: string,
		options?: { timeoutMs?: number },
	): Promise<readonly OrthancLookupHit[]>;
	/**
	 * `POST /instances`: stores one DICOM file (the CD and zip import commit).
	 * Orthanc answers with the stored instance's identifiers; an instance it
	 * already holds is `AlreadyStored`, not an error.
	 */
	postInstance(
		bytes: Uint8Array,
		options?: { timeoutMs?: number },
	): Promise<{ id: string; parentStudy: string; status: string }>;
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

	async function stream(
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
			opts?.timeoutMs ?? options.timeoutMs,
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
		} finally {
			clearTimeout(timer);
		}
	}

	return {
		stream,
		async lookup(uid, opts) {
			// Text, not JSON: Orthanc looks up the body as it is.
			let response: Response;
			try {
				response = await doFetch(`${base}/tools/lookup`, {
					method: 'POST',
					headers: {
						authorization,
						accept: 'application/json',
						'content-type': 'text/plain',
					},
					body: uid,
					signal: AbortSignal.timeout(opts?.timeoutMs ?? options.timeoutMs),
					redirect: 'error',
				});
			} catch (error) {
				throw new OrthancError(
					'orthanc.unreachable',
					'Orthanc is unreachable (/tools/lookup)',
					{ cause: error },
				);
			}
			if (!response.ok) {
				await response.body?.cancel().catch(() => undefined);
				throw statusError(response.status, '/tools/lookup');
			}
			return (await response.json()) as OrthancLookupHit[];
		},
		async postInstance(bytes, opts) {
			let response: Response;
			try {
				response = await doFetch(`${base}/instances`, {
					method: 'POST',
					headers: {
						authorization,
						accept: 'application/json',
						'content-type': 'application/dicom',
					},
					body: bytes as Uint8Array<ArrayBuffer>,
					signal: AbortSignal.timeout(opts?.timeoutMs ?? options.timeoutMs),
					redirect: 'error',
				});
			} catch (error) {
				throw new OrthancError(
					'orthanc.unreachable',
					'Orthanc is unreachable (/instances)',
					{ cause: error },
				);
			}
			if (!response.ok) {
				await response.body?.cancel().catch(() => undefined);
				throw statusError(response.status, '/instances');
			}
			try {
				const answer = (await response.json()) as {
					// biome-ignore lint/style/useNamingConvention: Orthanc's JSON
					ID?: string;
					// biome-ignore lint/style/useNamingConvention: Orthanc's JSON
					ParentStudy?: string;
					// biome-ignore lint/style/useNamingConvention: Orthanc's JSON
					Status?: string;
				};
				if (!answer.ID || !answer.ParentStudy)
					throw new Error('no identifiers');
				return {
					id: answer.ID,
					parentStudy: answer.ParentStudy,
					status: answer.Status ?? 'Success',
				};
			} catch (error) {
				throw new OrthancError(
					'orthanc.bad-response',
					'Orthanc sent an unexpected answer (/instances)',
					{ status: response.status, cause: error },
				);
			}
		},
		getJson: (path, opts) => request('GET', path, undefined, opts?.timeoutMs),
		postJson: (path, body, opts) =>
			request('POST', path, body, opts?.timeoutMs),
		async ping(opts) {
			await request('GET', '/system', undefined, opts?.timeoutMs);
		},
	};
}
