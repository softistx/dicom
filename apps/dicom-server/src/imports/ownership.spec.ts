import { describe, expect, it } from 'bun:test';
import { SCOPES } from '../auth';
import {
	commit,
	create,
	type Harness,
	STUDY_A,
	setup,
	status,
	testIssuer,
	twoStudies,
	upload,
	useImportHarness,
} from './harness';

useImportHarness();

const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const CHOICE = {
	studyInstanceUids: [STUDY_A],
	patient: { id: 'NEW-9', issuer: null },
};

/** A call made by another machine client that holds `dicom:import` too. */
async function request(
	h: Harness,
	method: string,
	path: string,
	{
		client = 'client-1',
		body,
	}: { client?: string | undefined; body?: unknown } = {},
) {
	const token = await testIssuer().token({
		scope: SCOPES.import,
		sub: client,
		// biome-ignore lint/style/useNamingConvention: a JWT claim
		client_id: client,
	});
	const response = await h.app.request(`http://dicom-server${path}`, {
		method,
		headers: {
			authorization: `Bearer ${token}`,
			'content-type': 'application/json',
		},
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	const text = await response.text();
	return {
		status: response.status,
		body: text ? (JSON.parse(text) as { code?: string }) : undefined,
	};
}

type Operation = readonly [method: string, path: string, body?: unknown];

const operations = (importId: string, query = ''): Operation[] => [
	['GET', `/v1/imports/${importId}${query}`],
	['POST', `/v1/imports/${importId}/commit${query}`, CHOICE],
	['DELETE', `/v1/imports/${importId}${query}`],
];

async function parsed(h: Harness) {
	const created = await create(h);
	await upload(h, created, twoStudies());
	return created;
}

/** The three operations answer exactly as for an id that does not exist, and change nothing. */
async function expectHidden(
	h: Harness,
	importId: string,
	{
		client,
		query,
	}: { client?: string | undefined; query?: string | undefined },
) {
	const before = JSON.stringify(await h.store.get(importId));
	const unknown = operations(UNKNOWN_ID, query);
	for (const [index, [method, path, body]] of operations(
		importId,
		query,
	).entries()) {
		const answer = await request(h, method, path, { client, body });
		const [, unknownPath] = unknown[index] as Operation;
		expect(answer.status).toBe(404);
		expect(answer).toEqual(
			await request(h, method, unknownPath, { client, body }),
		);
	}
	expect(JSON.stringify(await h.store.get(importId))).toBe(before);
	expect(h.posted).toHaveLength(0);
}

describe('an import belongs to the client that created it', () => {
	it('answers another client as if the import did not exist', async () => {
		const h = setup();
		const { importId } = await parsed(h);
		await expectHidden(h, importId, { client: 'client-2' });
		expect((await status(h, importId)).body.status).toBe('parsed');
		expect(h.quarantine.objects.size).toBeGreaterThan(0);
	});

	it('hides a committed result from another client', async () => {
		const h = setup();
		const { importId } = await parsed(h);
		expect((await commit(h, importId, CHOICE)).status).toBe(200);
		const answer = await request(h, 'POST', `/v1/imports/${importId}/commit`, {
			client: 'client-2',
			body: CHOICE,
		});
		expect(answer.status).toBe(404);
		expect(answer.body?.code).toBe('import.not-found');
	});

	it('refuses an organisation other than the one of creation', async () => {
		const h = setup();
		const { importId } = await parsed(h);
		await expectHidden(h, importId, { query: '?organizationId=org-2' });
		await expectHidden(h, importId, { query: '?organizationId=' });
	});

	it('accepts the organisation of creation', async () => {
		const h = setup();
		const { importId } = await parsed(h);
		const query = '?organizationId=org-1';
		for (const [method, path, body] of operations(importId, query)) {
			const answer = await request(h, method, path, { body });
			expect(answer.status).toBe(method === 'DELETE' ? 204 : 200);
		}
	});

	it('gives nobody an import staged without an owner', async () => {
		const h = setup();
		const created = await create(h);
		const record = await h.store.get(created.importId);
		if (!record) throw new Error('no record');
		const { clientId: _, ...ownerless } = record;
		await h.store.put(ownerless, 1000);
		expect((await upload(h, created, twoStudies())).status).toBe(401);
		await expectHidden(h, created.importId, {});
		// It is not opened to anybody: it goes with the usual retention.
		h.advance(86_401_000);
		await h.service.sweep();
		expect(await h.store.get(created.importId)).toBeUndefined();
	});
});
