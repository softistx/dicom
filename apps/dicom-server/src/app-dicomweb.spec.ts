import { describe, expect, it } from 'bun:test';
import { createApp } from './app';
import { fakeClavix } from './app-harness';
import { createMetrics } from './metrics';
import { memoryStore } from './tickets/testing';
import { createTicketService } from './tickets/tickets';
import { createWorklistStore } from './worklist';

const { verifier, build } = fakeClavix();

describe('/v1/dicomweb', () => {
	const STUDY_A = '1.2.826.0.1.3680043.1';
	const STUDY_B = '1.2.826.0.1.3680043.2';
	const metadata = `/v1/dicomweb/studies/${STUDY_A}/metadata`;

	it('is not mounted unless wired: the path falls to the machine guard', async () => {
		const { app } = build({});
		const response = await app.request(metadata);
		expect(response.status).toBe(401);
		expect(response.headers.get('www-authenticate')).toBe('Bearer');
	});

	it('is a ticket route outside the machine guard when wired', async () => {
		const tickets = createTicketService({ store: memoryStore() });
		const seen: string[] = [];
		const app = createApp({
			verifier: verifier(),
			metrics: createMetrics(),
			tickets,
			checks: {},
			healthTimeoutMs: 200,
			worklist: createWorklistStore({
				directory: '/nonexistent',
				uidRoot: '2.25',
			}),
			dicomweb: {
				orthanc: {
					stream: async (path) => {
						seen.push(path);
						return new Response('[]', {
							status: 200,
							headers: { 'content-type': 'application/dicom+json' },
						});
					},
					lookup: async () => [],
				},
			},
		});
		const { ticket } = await tickets.issue({
			organizationId: 'org-1',
			scope: 'view',
			studyInstanceUids: [STUDY_A],
			subject: { kind: 'patient', id: 'p-1' },
		});
		const ok = await app.request(metadata, {
			headers: { authorization: `DicomTicket ${ticket}` },
		});
		expect(ok.status).toBe(200);
		const noTicket = await app.request(metadata);
		expect(noTicket.status).toBe(401);
		expect(noTicket.headers.get('www-authenticate')).toBe('DicomTicket');
		expect(seen).toEqual([`/dicom-web/studies/${STUDY_A}/metadata`]);
		const other = await app.request(
			`/v1/dicomweb/studies/${STUDY_B}/metadata`,
			{ headers: { authorization: `DicomTicket ${ticket}` } },
		);
		expect(other.status).toBe(403);
	});
});
