import { type OrthancOptions, orthancConnection } from './orthanc-connection';
import {
	lookupUid,
	type OrthancLookupHit,
	storeInstance,
} from './orthanc-instances';
import {
	type OrthancStreamHeaders,
	requestJson,
	streamResource,
} from './orthanc-requests';

/**
 * The internal client of Orthanc's REST API. Orthanc answers on the stack's
 * internal network only; this is the one place that talks to it. Every call
 * has a timeout and every failure is an `OrthancError` with a stable code, so
 * a route maps it to its own answer and never leaks Orthanc's text.
 */

export { OrthancError, type OrthancErrorCode } from './orthanc-error';
export type { OrthancLookupHit, OrthancOptions, OrthancStreamHeaders };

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

export function createOrthancClient(options: OrthancOptions): OrthancClient {
	const connection = orthancConnection(options);
	return {
		stream: (path, opts) => streamResource(connection, path, opts),
		lookup: (uid, opts) => lookupUid(connection, uid, opts),
		postInstance: (bytes, opts) => storeInstance(connection, bytes, opts),
		getJson: (path, opts) =>
			requestJson(connection, 'GET', path, undefined, opts?.timeoutMs),
		postJson: (path, body, opts) =>
			requestJson(connection, 'POST', path, body, opts?.timeoutMs),
		async ping(opts) {
			await requestJson(
				connection,
				'GET',
				'/system',
				undefined,
				opts?.timeoutMs,
			);
		},
	};
}
