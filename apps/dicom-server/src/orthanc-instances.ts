import type { OrthancConnection } from './orthanc-connection';
import { OrthancError, statusError } from './orthanc-error';

/** One hit of `POST /tools/lookup` (Orthanc's own field names). */
export interface OrthancLookupHit {
	// biome-ignore lint/style/useNamingConvention: Orthanc's JSON
	readonly ID: string;
	// biome-ignore lint/style/useNamingConvention: Orthanc's JSON
	readonly Type: string;
}

export async function lookupUid(
	{ doFetch, base, authorization, timeoutMs }: OrthancConnection,
	uid: string,
	opts?: { timeoutMs?: number },
): Promise<readonly OrthancLookupHit[]> {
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
			signal: AbortSignal.timeout(opts?.timeoutMs ?? timeoutMs),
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
}

export async function storeInstance(
	{ doFetch, base, authorization, timeoutMs }: OrthancConnection,
	bytes: Uint8Array,
	opts?: { timeoutMs?: number },
): Promise<{ id: string; parentStudy: string; status: string }> {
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
			signal: AbortSignal.timeout(opts?.timeoutMs ?? timeoutMs),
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
		if (!answer.ID || !answer.ParentStudy) throw new Error('no identifiers');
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
}
