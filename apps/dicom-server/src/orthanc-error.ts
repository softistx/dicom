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

export function statusError(status: number, path: string): OrthancError {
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

/** A request that got no answer: out of time, or nobody there. */
export function transportError(error: unknown, path: string): OrthancError {
	if (
		error instanceof DOMException &&
		(error.name === 'TimeoutError' || error.name === 'AbortError')
	) {
		return new OrthancError(
			'orthanc.timeout',
			`Orthanc did not answer ${path} in time`,
			{ cause: error },
		);
	}
	return new OrthancError(
		'orthanc.unreachable',
		`Orthanc is unreachable (${path})`,
		{ cause: error },
	);
}
