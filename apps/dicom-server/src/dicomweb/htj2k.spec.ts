// biome-ignore-all lint/style/useNamingConvention: Orthanc's JSON
import { describe, expect, it } from 'bun:test';
import { alxia } from '@softistx/alxia';
import type { Htj2kServer } from '../htj2k/serve';
import { memoryStore } from '../tickets/testing';
import { createTicketService } from '../tickets/tickets';
import { dicomwebRoutes } from './routes';

const A = '1.2.3.4';
const FRAME = `studies/${A}/series/1.2.3.4.1/instances/1.2.3.4.1.1/frames/1`;
const HTJ2K =
	'multipart/related; type="image/jphc"; transfer-syntax=1.2.840.10008.1.2.4.202';

async function build(htj2k: Htj2kServer) {
	const tickets = createTicketService({ store: memoryStore() });
	const upstream: string[] = [];
	const app = alxia().group('/v1/dicomweb', (g) =>
		g.plugin(
			dicomwebRoutes({
				tickets,
				htj2k,
				orthanc: {
					async stream(path) {
						upstream.push(path);
						return new Response('original', { status: 200 });
					},
					async lookup() {
						return [];
					},
				},
			}),
		),
	);
	const { ticket } = await tickets.issue({
		organizationId: 'org-1',
		scope: 'view',
		studyInstanceUids: [A],
		subject: { kind: 'patient', id: 'p-1' },
		ttlSeconds: 300,
	});
	const get = (headers: Record<string, string>) =>
		app.request(`/v1/dicomweb/${FRAME}`, {
			headers: { authorization: `DicomTicket ${ticket}`, ...headers },
		});
	return { get, upstream };
}

describe('gateway HTJ2K branch', () => {
	it('serves the stored frame and never reaches Orthanc', async () => {
		const { get, upstream } = await build({
			serve: async () => ({
				contentType: 'multipart/related; boundary=b',
				body: new Blob([new Uint8Array([1, 2, 3])]).stream(),
			}),
		});
		const response = await get({ accept: HTJ2K });
		expect(response.status).toBe(200);
		expect(response.headers.get('content-type')).toBe(
			'multipart/related; boundary=b',
		);
		expect(response.headers.get('cache-control')).toBe('private, no-store');
		expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([
			1, 2, 3,
		]);
		expect(upstream).toEqual([]);
	});

	it('falls back to Orthanc when nothing is stored', async () => {
		const seen: string[] = [];
		const { get, upstream } = await build({
			serve: async ({ orthancPath }) => {
				seen.push(orthancPath);
				return undefined;
			},
		});
		const response = await get({ accept: HTJ2K });
		expect(await response.text()).toBe('original');
		expect(upstream).toHaveLength(1);
		expect(seen[0]).toContain('/frames/1');
	});

	it('leaves a range request to Orthanc', async () => {
		let asked = false;
		const { get, upstream } = await build({
			serve: async () => {
				asked = true;
				return undefined;
			},
		});
		await get({ accept: HTJ2K, range: 'bytes=0-9' });
		expect(asked).toBe(false);
		expect(upstream).toHaveLength(1);
	});
});
