import { describe, expect, it } from 'bun:test';
import { importUploadRequest } from './imports';
import { createDicomClient, DicomError } from './tickets';

function client(handler: (request: Request) => Response) {
	const seen: Request[] = [];
	const fake = (async (url: string | URL | Request, init?: RequestInit) => {
		const request = new Request(url, init);
		seen.push(request);
		return handler(request);
	}) as typeof fetch;
	return {
		seen,
		api: createDicomClient({
			baseUrl: 'https://dicom.example/',
			token: () => 'machine-token',
			fetch: fake,
		}),
	};
}

const ID = '0b9c1e0e-4f5a-4d3e-9a55-1d2f3a4b5c6d';

describe('imports.start', () => {
	it('posts the organisation and subject with the machine token', async () => {
		const start = {
			importId: ID,
			uploadTicket: `${ID}.secret`,
			expiresAt: '2026-12-14T01:00:00Z',
			maxBytes: 1024,
			maxFiles: 10,
		};
		const { api, seen } = client(() => Response.json(start, { status: 201 }));
		expect(
			await api.imports.start({ organizationId: 'org-1', subject: 'u-1' }),
		).toEqual(start);
		expect(seen[0]?.method).toBe('POST');
		expect(seen[0]?.url).toBe('https://dicom.example/v1/imports');
		expect(seen[0]?.headers.get('authorization')).toBe('Bearer machine-token');
		expect(await seen[0]?.json()).toEqual({
			organizationId: 'org-1',
			subject: 'u-1',
		});
	});
});

describe('imports.get', () => {
	it('reads the staged studies', async () => {
		const state = {
			importId: ID,
			status: 'parsed',
			committed: false,
			studies: [],
			errors: [],
			skipped: {},
		};
		const { api, seen } = client(() => Response.json(state));
		expect(await api.imports.get(ID)).toEqual(state as never);
		expect(seen[0]?.method).toBe('GET');
		expect(seen[0]?.url).toBe(`https://dicom.example/v1/imports/${ID}`);
	});

	it('throws the server code when the import is unknown', async () => {
		const { api } = client(() =>
			Response.json(
				{ code: 'import.not-found', message: 'No such import.' },
				{ status: 404 },
			),
		);
		const failure = await api.imports.get(ID).catch((error) => error);
		expect(failure).toBeInstanceOf(DicomError);
		expect(failure).toMatchObject({ code: 'import.not-found', status: 404 });
	});
});

describe('imports.commit', () => {
	it('sends the chosen studies and the confirmed patient', async () => {
		const answer = {
			studies: [
				{ studyInstanceUid: '1.2.3', instanceCount: 4, event: 'emitted' },
			],
		};
		const { api, seen } = client(() => Response.json(answer));
		const input = {
			studyInstanceUids: ['1.2.3'],
			patient: { id: 'P-1', issuer: 'hospital' },
		};
		expect(await api.imports.commit(ID, input)).toEqual(answer as never);
		expect(seen[0]?.method).toBe('POST');
		expect(seen[0]?.url).toBe(`https://dicom.example/v1/imports/${ID}/commit`);
		expect(await seen[0]?.json()).toEqual(input);
	});

	it('throws a busy import as a DicomError', async () => {
		const { api } = client(() =>
			Response.json(
				{ code: 'import.busy', message: 'Being committed.' },
				{ status: 409 },
			),
		);
		const failure = await api.imports
			.commit(ID, { studyInstanceUids: ['1.2'], patient: { id: 'P' } })
			.catch((error) => error);
		expect(failure).toMatchObject({ code: 'import.busy', status: 409 });
	});
});

describe('imports.abort', () => {
	it('deletes the import', async () => {
		const { api, seen } = client(() => new Response(null, { status: 204 }));
		await api.imports.abort(ID);
		expect(seen[0]?.method).toBe('DELETE');
		expect(seen[0]?.url).toBe(`https://dicom.example/v1/imports/${ID}`);
	});
});

describe('importUploadRequest', () => {
	it('builds the streamed upload with the import ticket and no machine token', () => {
		expect(
			importUploadRequest('https://dicom.example/', {
				importId: ID,
				uploadTicket: `${ID}.secret`,
			}),
		).toEqual({
			url: `https://dicom.example/v1/imports/${ID}/content`,
			method: 'PUT',
			headers: { authorization: `ImportTicket ${ID}.secret` },
		});
	});
});

describe('imports scoped to an organisation', () => {
	it('names the organisation on get, commit and abort', async () => {
		const { api, seen } = client((request) =>
			request.method === 'DELETE'
				? new Response(null, { status: 204 })
				: Response.json({}),
		);
		const scope = { organizationId: 'org/1 &' };
		await api.imports.get(ID, scope);
		await api.imports.commit(
			ID,
			{ studyInstanceUids: ['1.2'], patient: { id: 'P' } },
			scope,
		);
		await api.imports.abort(ID, scope);
		const query = '?organizationId=org%2F1%20%26';
		expect(seen.map((request) => request.url)).toEqual([
			`https://dicom.example/v1/imports/${ID}${query}`,
			`https://dicom.example/v1/imports/${ID}/commit${query}`,
			`https://dicom.example/v1/imports/${ID}${query}`,
		]);
	});
});
