import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
} from 'bun:test';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	cancelWorklistItem,
	DicomServerError,
	InvalidAccessionNumberError,
	publishWorklistItem,
	type WorklistItem,
} from '../../../packages/dicom/src';
import { createApp } from './app';
import { SCOPES } from './auth';
import { createMetrics } from './metrics';
import { startTestIssuer, type TestIssuer } from './test-issuer';
import { memoryStore } from './tickets/testing';
import { createTicketService } from './tickets/tickets';
import { createWorklistStore } from './worklist';

let issuer: TestIssuer;
let directory: string;

beforeAll(async () => {
	issuer = await startTestIssuer();
});
afterAll(() => issuer.stop());
beforeEach(async () => {
	directory = await mkdtemp(join(tmpdir(), 'worklist-'));
});

const item: WorklistItem = {
	organizationId: 'org-1',
	accessionNumber: 'ACC-0001',
	patient: {
		id: 'P-1',
		issuer: 'hospital',
		familyName: 'Doe',
		givenName: 'Jane',
		birthDate: '1980-02-03',
		sex: 'F',
	},
	procedure: { code: 'CT-CHEST', description: 'CT chest' },
	modality: 'CT',
	stationAeTitle: 'TESTMOD',
	scheduledStart: '2026-12-15T09:30',
	priority: 'urgent',
	requestingPhysician: 'Roe^Richard',
};

/** A fake Orthanc holding one study of the given patient under the given UID. */
function holder(uid: string, patientId: string) {
	const id = '00112233-44556677-8899aabb-ccddeeff-00112233';
	return {
		async lookup(asked: string) {
			return asked === uid ? [{ ID: id, Type: 'Study' }] : [];
		},
		async getJson<T>(): Promise<T> {
			return {
				PatientMainDicomTags: { PatientID: patientId },
			} as T;
		},
	};
}

function build(uidRoot = '2.25', orthanc?: ReturnType<typeof holder>) {
	if (orthanc) {
		return createApp({
			tickets: createTicketService({ store: memoryStore() }),
			verifier: issuer.verifier,
			metrics: createMetrics(),
			checks: {},
			healthTimeoutMs: 200,
			worklist: createWorklistStore({ directory, uidRoot, orthanc }),
		});
	}
	const app = createApp({
		tickets: createTicketService({ store: memoryStore() }),
		verifier: issuer.verifier,
		metrics: createMetrics(),
		checks: {},
		healthTimeoutMs: 200,
		worklist: createWorklistStore({ directory, uidRoot }),
	});
	return app;
}

async function client(
	scope = SCOPES.worklist,
	uidRoot?: string,
	orthanc?: ReturnType<typeof holder>,
) {
	const app = build(uidRoot, orthanc);
	const token = await issuer.token({ scope });
	return {
		app,
		options: {
			baseUrl: 'http://dicom-server',
			token,
			fetch: ((url: string | URL | Request, init?: RequestInit) =>
				app.request(String(url), init)) as typeof fetch,
		},
	};
}

describe('the worklist routes', () => {
	it('refuses a token without the worklist scope on both routes', async () => {
		const { app } = await client();
		const headers = {
			authorization: `Bearer ${await issuer.token({ scope: SCOPES.tickets })}`,
			'content-type': 'application/json',
		};
		const put = await app.request('/v1/worklist/ACC-0001', {
			method: 'PUT',
			headers,
			body: JSON.stringify(item),
		});
		expect(put.status).toBe(403);
		expect(((await put.json()) as { scope: string }).scope).toBe(
			'dicom:worklist',
		);
		const del = await app.request('/v1/worklist/ACC-0001', {
			method: 'DELETE',
			headers,
		});
		expect(del.status).toBe(403);
		expect(await readdir(directory)).toEqual([]);
	});

	it('refuses a missing token, and a person token', async () => {
		const { app } = await client();
		expect(
			(await app.request('/v1/worklist/ACC-0001', { method: 'PUT' })).status,
		).toBe(401);
		const person = await issuer.token({ sub: 'user-9' });
		expect(
			(
				await app.request('/v1/worklist/ACC-0001', {
					method: 'DELETE',
					headers: { authorization: `Bearer ${person}` },
				})
			).status,
		).toBe(403);
	});

	it('publishes, replaces without adding, and cancels', async () => {
		const { options } = await client();
		const first = await publishWorklistItem(options, item);
		expect(first.studyInstanceUid).toMatch(/^2\.25\.\d+$/);
		const again = await publishWorklistItem(options, {
			...item,
			scheduledStart: '2026-12-15T10:00',
		});
		expect(again).toEqual(first);
		expect(
			(await readdir(directory)).filter((f) => f.endsWith('.wl')),
		).toHaveLength(1);
		await cancelWorklistItem(options, 'ACC-0001', { organizationId: 'org-1' });
		expect(await readdir(directory)).toEqual([]);
		// Already gone: still a success.
		await cancelWorklistItem(options, 'ACC-0001', { organizationId: 'org-1' });
	});

	it('refuses impossible dates and a cancel without an organisation', async () => {
		const server = await client();
		const headers = {
			authorization: `Bearer ${server.options.token}`,
			'content-type': 'application/json',
		};
		for (const patch of [
			{ patient: { ...item.patient, birthDate: '1980-13-45' } },
			{ scheduledStart: '2026-99-99T99:99' },
			{ scheduledStart: '2026-12-15T24:00' },
		]) {
			const response = await server.app.request('/v1/worklist/ACC-0001', {
				method: 'PUT',
				headers,
				body: JSON.stringify({ ...item, ...patch }),
			});
			expect(response.status).toBe(400);
		}
		const del = await server.app.request('/v1/worklist/ACC-0001', {
			method: 'DELETE',
			headers,
		});
		expect(del.status).toBe(400);
	});

	it('keeps the given study UID, and generates one under a custom root', async () => {
		const given = await client();
		const uid = '1.2.826.0.1.3680043.10.1139.77';
		expect(
			await publishWorklistItem(given.options, {
				...item,
				studyInstanceUid: uid,
			}),
		).toEqual({ studyInstanceUid: uid });
		const custom = await client(SCOPES.worklist, '1.2.826.0.1.3680043.10.1139');
		const generated = await publishWorklistItem(custom.options, {
			...item,
			accessionNumber: 'ACC-0002',
		});
		expect(
			generated.studyInstanceUid.startsWith('1.2.826.0.1.3680043.10.1139.'),
		).toBe(true);
		expect(generated.studyInstanceUid.length).toBeLessThanOrEqual(64);
	});

	it('answers worklist.conflict for another organisation and for another study UID', async () => {
		const { options } = await client();
		await publishWorklistItem(options, item);
		const other = await publishWorklistItem(options, {
			...item,
			organizationId: 'org-2',
		}).catch((error) => error);
		expect(other).toBeInstanceOf(DicomServerError);
		expect((other as DicomServerError).code).toBe('worklist.conflict');
		expect((other as DicomServerError).status).toBe(409);
		const uid = await publishWorklistItem(options, {
			...item,
			studyInstanceUid: '1.2.3',
		}).catch((error) => error);
		expect((uid as DicomServerError).code).toBe('worklist.conflict');
		const del = await cancelWorklistItem(options, 'ACC-0001', {
			organizationId: 'org-2',
		}).catch((error) => error);
		expect((del as DicomServerError).code).toBe('worklist.conflict');
		expect(
			(await readdir(directory)).filter((f) => f.endsWith('.wl')),
		).toHaveLength(1);
	});

	it('answers worklist.study-conflict for a study UID that exists for another patient', async () => {
		const { options } = await client(
			SCOPES.worklist,
			undefined,
			holder('1.2.3', 'OTHER-PATIENT'),
		);
		const refused = await publishWorklistItem(options, {
			...item,
			studyInstanceUid: '1.2.3',
		}).catch((error) => error);
		expect(refused).toBeInstanceOf(DicomServerError);
		expect((refused as DicomServerError).code).toBe('worklist.study-conflict');
		expect((refused as DicomServerError).status).toBe(409);
		expect(
			(await readdir(directory)).filter((f) => f.endsWith('.wl')),
		).toHaveLength(0);
		// The same UID for the same patient is accepted, and so is an unknown UID.
		const same = await client(
			SCOPES.worklist,
			undefined,
			holder('1.2.3', 'P-1'),
		);
		const ok = await publishWorklistItem(same.options, {
			...item,
			studyInstanceUid: '1.2.3',
		});
		expect(ok.studyInstanceUid).toBe('1.2.3');
	});

	it('refuses an invalid accession number before the call, and again on the server', async () => {
		const calls: string[] = [];
		const options = {
			baseUrl: 'http://dicom-server',
			token: 't',
			fetch: (async (url: string | URL | Request) => {
				calls.push(String(url));
				return new Response('{}');
			}) as unknown as typeof fetch,
		};
		for (const bad of [
			'',
			'A'.repeat(17),
			'A\\B',
			' ACC',
			'ACC ',
			'ACCé',
			'A\nB',
		]) {
			await expect(
				publishWorklistItem(options, { ...item, accessionNumber: bad }),
			).rejects.toBeInstanceOf(InvalidAccessionNumberError);
			await expect(
				cancelWorklistItem(options, bad, { organizationId: 'org-1' }),
			).rejects.toBeInstanceOf(InvalidAccessionNumberError);
		}
		expect(calls).toEqual([]);

		const { app } = await client();
		const response = await app.request(`/v1/worklist/${'A'.repeat(17)}`, {
			method: 'PUT',
			headers: {
				authorization: `Bearer ${await issuer.token()}`,
				'content-type': 'application/json',
			},
			body: JSON.stringify({ ...item, accessionNumber: 'A'.repeat(17) }),
		});
		expect(response.status).toBe(400);
		expect(((await response.json()) as { code: string }).code).toBe(
			'worklist.invalid-accession',
		);
	});

	it('names the refused fields of a bad body, never their values', async () => {
		const { app } = await client();
		const response = await app.request('/v1/worklist/ACC-0001', {
			method: 'PUT',
			headers: {
				authorization: `Bearer ${await issuer.token()}`,
				'content-type': 'application/json',
			},
			body: JSON.stringify({
				...item,
				patient: {
					...item.patient,
					familyName: 'Do^e',
					birthDate: 'secret-date',
				},
				accessionNumber: 'ACC-9999',
			}),
		});
		expect(response.status).toBe(400);
		const text = await response.text();
		expect(JSON.parse(text).code).toBe('worklist.invalid');
		expect(text).toContain('patient.familyName');
		expect(text).not.toContain('secret-date');
		const mismatch = await app.request('/v1/worklist/ACC-0001', {
			method: 'PUT',
			headers: {
				authorization: `Bearer ${await issuer.token()}`,
				'content-type': 'application/json',
			},
			body: JSON.stringify({ ...item, accessionNumber: 'ACC-9999' }),
		});
		expect(mismatch.status).toBe(400);
		expect(await readdir(directory)).toEqual([]);
	});

	it('writes a DICOM Part 10 file Orthanc can serve', async () => {
		const { options } = await client();
		const { studyInstanceUid } = await publishWorklistItem(options, item);
		const name =
			(await readdir(directory)).find((f) => f.endsWith('.wl')) ?? '';
		expect(name).toBe(`${Buffer.from('ACC-0001').toString('hex')}.wl`);
		const bytes = new Uint8Array(await readFile(join(directory, name)));
		expect(new TextDecoder().decode(bytes.slice(128, 132))).toBe('DICM');
		const text = new TextDecoder('latin1').decode(bytes);
		for (const needle of [
			'Doe^Jane',
			'ACC-0001',
			studyInstanceUid,
			'TESTMOD',
			'20261215',
			'093000',
			'HIGH',
		]) {
			expect(text).toContain(needle);
		}
		// Every element is even-length: the file's size is even too.
		expect(bytes.length % 2).toBe(0);
	});

	it('returns 503 when the folder cannot be written', async () => {
		await rm(directory, { recursive: true });
		const app = createApp({
			tickets: createTicketService({ store: memoryStore() }),
			verifier: issuer.verifier,
			metrics: createMetrics(),
			checks: {},
			healthTimeoutMs: 200,
			worklist: createWorklistStore({
				directory: '/proc/nope/worklists',
				uidRoot: '2.25',
			}),
		});
		const response = await app.request('/v1/worklist/ACC-0001', {
			method: 'PUT',
			headers: {
				authorization: `Bearer ${await issuer.token()}`,
				'content-type': 'application/json',
			},
			body: JSON.stringify(item),
		});
		expect(response.status).toBe(503);
		expect(((await response.json()) as { code: string }).code).toBe(
			'worklist.unavailable',
		);
	});
});
