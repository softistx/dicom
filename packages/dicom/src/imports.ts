/** Client types and helpers for dicom-server's `/v1/imports` staging API (docs/import.md). */

export interface StartImportInput {
	readonly organizationId: string;
	/** Who uploads: an opaque id of the consuming app, 1 to 256 characters. */
	readonly subject: string;
}

export interface ImportStart {
	readonly importId: string;
	/** `<importId>.<secret>`: valid for one upload, sent as `Authorization: ImportTicket <uploadTicket>`. */
	readonly uploadTicket: string;
	/** ISO 8601, the end of the upload ticket. */
	readonly expiresAt: string;
	readonly maxBytes: number;
	readonly maxFiles: number;
}

export type ImportStatus = 'uploading' | 'parsed' | 'failed';

export interface ImportStudy {
	/** After a commit that remapped the study, the UID it was stored under. */
	readonly studyInstanceUid: string;
	/** Set after a commit that remapped the study: the UID it came with. */
	readonly originalStudyInstanceUid?: string;
	/** What the media says, for the identity check. */
	readonly dicomPatient: {
		readonly id: string | null;
		readonly name: string | null;
		readonly birthDate: string | null;
		readonly sex: string | null;
	};
	readonly studyDate: string | null;
	readonly modalities: readonly string[];
	readonly description: string | null;
	readonly instanceCount: number;
}

export interface ImportProblem {
	readonly code: string;
	readonly message: string;
}

export interface ImportState {
	readonly importId: string;
	readonly status: ImportStatus;
	readonly committed: boolean;
	readonly studies: readonly ImportStudy[];
	readonly errors: readonly ImportProblem[];
	/** What was left out, by reason (`notDicom`, `encrypted`, `duplicate`, ...). Null before the upload is read. */
	readonly skipped: Readonly<Record<string, number>> | null;
}

export interface CommitImportInput {
	/** The studies to keep, from the import's `studies`. */
	readonly studyInstanceUids: readonly string[];
	/** The identity the app confirmed; the patient tags are rewritten to it. */
	readonly patient: { readonly id: string; readonly issuer?: string | null };
}

export interface CommittedStudy {
	readonly studyInstanceUid: string;
	readonly originalStudyInstanceUid?: string;
	readonly instanceCount: number;
	readonly event: 'emitted' | 'unchanged';
}

export interface ImportCommit {
	readonly studies: readonly CommittedStudy[];
}

export interface ImportScope {
	/**
	 * The organisation the caller acts for. Sent with the call: an import
	 * created for another one answers `404 import.not-found`. Pass it whenever
	 * your app serves more than one organisation.
	 */
	readonly organizationId?: string;
}

export interface ImportsClient {
	/** `POST /v1/imports` (scope `dicom:import`). */
	start(input: StartImportInput): Promise<ImportStart>;
	/** `GET /v1/imports/{importId}` (scope `dicom:import`). */
	get(importId: string, scope?: ImportScope): Promise<ImportState>;
	/** `POST /v1/imports/{importId}/commit` (scope `dicom:import`); sending it again is safe. */
	commit(
		importId: string,
		input: CommitImportInput,
		scope?: ImportScope,
	): Promise<ImportCommit>;
	/** `DELETE /v1/imports/{importId}` (scope `dicom:import`): removes everything held. */
	abort(importId: string, scope?: ImportScope): Promise<void>;
}

export interface ImportUploadRequest {
	readonly url: string;
	readonly method: 'PUT';
	readonly headers: { readonly authorization: string };
}

/**
 * The URL and header of the archive upload (`PUT /v1/imports/{importId}/content`). No machine
 * token: the ticket authorises it. Stream the body with `duplex: 'half'`:
 * `fetch(req.url, { method: req.method, headers: req.headers, body, duplex: 'half' })`.
 */
export function importUploadRequest(
	baseUrl: string,
	start: Pick<ImportStart, 'importId' | 'uploadTicket'>,
): ImportUploadRequest {
	return {
		url: `${baseUrl.replace(/\/+$/, '')}/v1/imports/${encodeURIComponent(start.importId)}/content`,
		method: 'PUT',
		headers: { authorization: `ImportTicket ${start.uploadTicket}` },
	};
}

type Send = (method: string, path: string, body?: unknown) => Promise<Response>;

export function createImportsClient(send: Send): ImportsClient {
	const path = (importId: string) =>
		`/v1/imports/${encodeURIComponent(importId)}`;
	const query = (scope?: ImportScope) =>
		scope?.organizationId === undefined
			? ''
			: `?organizationId=${encodeURIComponent(scope.organizationId)}`;
	return {
		async start(input) {
			return (await (
				await send('POST', '/v1/imports', input)
			).json()) as ImportStart;
		},
		async get(importId, scope) {
			return (await (
				await send('GET', `${path(importId)}${query(scope)}`)
			).json()) as ImportState;
		},
		async commit(importId, input, scope) {
			return (await (
				await send('POST', `${path(importId)}/commit${query(scope)}`, input)
			).json()) as ImportCommit;
		},
		async abort(importId, scope) {
			await send('DELETE', `${path(importId)}${query(scope)}`);
		},
	};
}
