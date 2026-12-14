import { assertAccessionNumber } from './accession';

/** One Modality Worklist entry (docs/contract.md, "Modality Worklist"). */
export interface WorklistItem {
	readonly organizationId: string;
	readonly accessionNumber: string;
	readonly patient: {
		readonly id: string;
		readonly issuer: string;
		readonly familyName: string;
		readonly givenName: string;
		/** `YYYY-MM-DD`. */
		readonly birthDate: string;
		readonly sex: 'M' | 'F' | 'O';
	};
	readonly procedure: { readonly code: string; readonly description: string };
	/** A DICOM modality code (`CT`, `MR`, `US`, `CR`…). */
	readonly modality: string;
	/** The modality's AE title; omitted, any station may query the entry. */
	readonly stationAeTitle?: string;
	/** The local wall-clock start, `YYYY-MM-DDTHH:mm[:ss]`; an offset or `Z` is read as written, never converted. */
	readonly scheduledStart: string;
	readonly priority: 'routine' | 'urgent' | 'stat';
	readonly requestingPhysician: string;
	/** Generated under the instance's UID root when omitted. */
	readonly studyInstanceUid?: string;
}

export interface DicomServerClientOptions {
	/** The dicom-server origin, for example `http://dicom-server:3000`. */
	readonly baseUrl: string;
	/** A Clavix machine token with the scope `dicom:worklist`, or a function returning a fresh one. */
	readonly token: string | (() => string | Promise<string>);
	readonly timeoutMs?: number;
	/** Replaced in specs. */
	readonly fetch?: typeof fetch;
}

/** dicom-server refused or failed the call; `code` is its stable error code (`worklist.conflict`…). */
export class DicomServerError extends Error {
	readonly code: string;
	readonly status: number;

	constructor(code: string, message: string, status: number) {
		super(message);
		this.name = 'DicomServerError';
		this.code = code;
		this.status = status;
	}
}

async function call(
	options: DicomServerClientOptions,
	method: 'PUT' | 'DELETE',
	path: string,
	body?: unknown,
): Promise<Response> {
	const token =
		typeof options.token === 'string' ? options.token : await options.token();
	const headers: Record<string, string> = {
		authorization: `Bearer ${token}`,
		accept: 'application/json',
	};
	const init: RequestInit = {
		method,
		headers,
		signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
		redirect: 'error',
	};
	if (body !== undefined) {
		headers['content-type'] = 'application/json';
		init.body = JSON.stringify(body);
	}
	const response = await (options.fetch ?? fetch)(
		`${options.baseUrl.replace(/\/+$/, '')}${path}`,
		init,
	);
	if (response.ok) return response;
	let code = 'dicom-server.failed';
	let message = `dicom-server answered ${response.status}`;
	try {
		const parsed = (await response.json()) as {
			code?: unknown;
			message?: unknown;
		};
		if (typeof parsed.code === 'string') code = parsed.code;
		if (typeof parsed.message === 'string') message = parsed.message;
	} catch {
		// Not JSON (a proxy's page): the status says enough.
	}
	throw new DicomServerError(code, message, response.status);
}

const path = (accessionNumber: string) =>
	`/v1/worklist/${encodeURIComponent(accessionNumber)}`;

/**
 * Publishes (or updates) a worklist entry. Idempotent: publishing the same
 * accession number again replaces the entry, never adds a second one, and the
 * study instance UID stays the one first given or generated. An invalid
 * accession number throws `InvalidAccessionNumberError` before any call.
 * A clash (the number belongs to another organisation, or a different study
 * UID is given) throws `DicomServerError` with the code `worklist.conflict`.
 */
export async function publishWorklistItem(
	options: DicomServerClientOptions,
	item: WorklistItem,
): Promise<{ studyInstanceUid: string }> {
	assertAccessionNumber(item.accessionNumber);
	const response = await call(options, 'PUT', path(item.accessionNumber), item);
	return (await response.json()) as { studyInstanceUid: string };
}

/**
 * Removes a worklist entry; removing one that is already gone succeeds.
 * `organizationId` makes dicom-server refuse (`worklist.conflict`) an entry of
 * another organisation.
 */
export async function cancelWorklistItem(
	options: DicomServerClientOptions,
	accessionNumber: string,
	cancel: { readonly organizationId?: string } = {},
): Promise<void> {
	assertAccessionNumber(accessionNumber);
	const query = cancel.organizationId
		? `?organizationId=${encodeURIComponent(cancel.organizationId)}`
		: '';
	const response = await call(
		options,
		'DELETE',
		`${path(accessionNumber)}${query}`,
	);
	await response.body?.cancel().catch(() => undefined);
}
