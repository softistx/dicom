// biome-ignore-all lint/style/useNamingConvention: Orthanc's REST JSON names its fields in PascalCase
import { describe, expect, it } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StudyReceivedEvent } from '@softistx/dicom';
import { createOrthancClient } from '../orthanc';
import { createFollower } from './follower';
import { createOrganizationResolver } from './organization';
import { memoryEventsState } from './state';
import {
	createStudyEvents,
	dicomDate,
	type StudyEventQueue,
} from './study-events';

const UID = '1.2.826.0.1.3680043.10.1139.1';

interface FakeStudy {
	accession?: string;
	instances: number;
	ae?: string;
}

/** A fake Orthanc: one study, a change list, an AE title per instance. */
function fakeOrthanc(
	studies: Record<string, FakeStudy>,
	changes: { Seq: number; ChangeType: string; ID: string }[],
	opts: { last?: () => number; failOn?: () => boolean } = {},
) {
	return createOrthancClient({
		url: 'http://orthanc:8042',
		user: 'u',
		password: 'p',
		timeoutMs: 200,
		fetch: (async (input: string) => {
			if (opts.failOn?.()) return new Response('x', { status: 503 });
			const url = new URL(input);
			const path = url.pathname;
			if (path === '/changes') {
				const since = Number(url.searchParams.get('since'));
				const limit = Number(url.searchParams.get('limit'));
				const rest = changes.filter((c) => c.Seq > since);
				const page = rest.slice(0, limit);
				return Response.json({
					Changes: page.map((c) => ({ ...c, ResourceType: 'Study' })),
					Done: rest.length <= limit,
					Last: opts.last
						? opts.last()
						: (page.at(-1)?.Seq ?? changes.at(-1)?.Seq ?? 0),
				});
			}
			const study = /^\/studies\/([^/]+)(\/series)?$/.exec(path);
			if (study) {
				const found = studies[study[1] ?? ''];
				if (!found) return new Response('no', { status: 404 });
				if (study[2]) {
					return Response.json([
						{
							MainDicomTags: { Modality: 'CT' },
							Instances: Array.from(
								{ length: found.instances },
								(_, i) => `i${i}`,
							),
						},
						{ MainDicomTags: { Modality: 'SR' }, Instances: ['sr'] },
					]);
				}
				return Response.json({
					MainDicomTags: {
						StudyInstanceUID: UID,
						AccessionNumber: found.accession ?? '',
						StudyDate: '20260101',
						StudyDescription: 'CT chest',
					},
					PatientMainDicomTags: {
						PatientID: 'P1',
						PatientName: 'Doe^Jane',
						PatientBirthDate: '19800203',
						PatientSex: 'F',
					},
				});
			}
			const meta = /^\/instances\/[^/]+\/metadata$/.exec(path);
			if (meta) {
				const found = Object.values(studies)[0];
				return Response.json(found?.ae ? { RemoteAET: found.ae } : {});
			}
			return new Response('no', { status: 404 });
		}) as unknown as typeof fetch,
	});
}

function memoryQueue() {
	const jobs = new Map<string, StudyReceivedEvent>();
	const queue: StudyEventQueue = {
		async add(data, { id }) {
			if (!jobs.has(id)) jobs.set(id, data);
		},
	};
	return { queue, jobs };
}

async function withWorklist<T>(
	sidecars: Record<string, string>,
	run: (dir: string) => Promise<T>,
) {
	const dir = await mkdtemp(join(tmpdir(), 'dicom-events-'));
	try {
		for (const [accession, organizationId] of Object.entries(sidecars)) {
			await writeFile(
				join(dir, `${Buffer.from(accession).toString('hex')}.json`),
				JSON.stringify({ organizationId, accessionNumber: accession }),
			);
		}
		return await run(dir);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

function setup(
	dir: string,
	orthanc: ReturnType<typeof fakeOrthanc>,
	state = memoryEventsState(),
	queue = memoryQueue(),
	aeOrganizations: Record<string, string> = { CT1: 'org-ae' },
) {
	const organizations = createOrganizationResolver({
		worklistDirectory: dir,
		aeOrganizations,
	});
	const events = createStudyEvents({
		queue: queue.queue,
		state,
		now: () => new Date('2026-12-14T15:00:00Z'),
	});
	const follower = createFollower({ orthanc, state, events, organizations });
	return { follower, state, queue };
}

const stable = (Seq: number) => ({ Seq, ChangeType: 'StableStudy', ID: 's1' });

describe('study events', () => {
	it('skips a stable study whose import commit is still running', async () => {
		await withWorklist({}, async (dir) => {
			const orthanc = fakeOrthanc(
				{ s1: { accession: 'ACC-1', instances: 2, ae: 'CT1' } },
				[stable(1)],
			);
			const { follower, state, queue } = setup(dir, orthanc);
			await state.markImporting(UID, 60);
			expect(await follower.runOnce()).toBe(0);
			expect(queue.jobs.size).toBe(0);
			await state.clearImporting(UID);
			expect(await state.isImporting(UID)).toBe(false);
		});
	});

	it('emits the contract payload for a stable study', async () => {
		await withWorklist({}, async (dir) => {
			const orthanc = fakeOrthanc(
				{ s1: { accession: 'ACC-1', instances: 2, ae: 'CT1' } },
				[{ Seq: 1, ChangeType: 'NewInstance', ID: 'i0' }, stable(2)],
			);
			const { follower, queue } = setup(dir, orthanc);
			expect(await follower.runOnce()).toBe(1);
			const [event] = [...queue.jobs.values()];
			expect(event).toEqual({
				eventId: event?.eventId as string,
				organizationId: 'org-ae',
				studyInstanceUid: UID,
				accessionNumber: 'ACC-1',
				update: false,
				source: 'modality',
				importId: null,
				dicomPatient: {
					id: 'P1',
					name: 'Doe^Jane',
					birthDate: '1980-02-03',
					sex: 'F',
				},
				modalities: ['CT', 'SR'],
				studyDate: '2026-01-01',
				description: 'CT chest',
				seriesCount: 2,
				instanceCount: 3,
				receivedAt: '2026-12-14T15:00:00.000Z',
			});
			expect(queue.jobs.has(event?.eventId as string)).toBe(true);
		});
	});

	it('takes the organisation from the worklist entry before the AE title, else null', async () => {
		await withWorklist({ 'ACC-1': 'org-worklist' }, async (dir) => {
			const withEntry = setup(
				dir,
				fakeOrthanc({ s1: { accession: 'ACC-1', instances: 1, ae: 'CT1' } }, [
					stable(1),
				]),
			);
			await withEntry.follower.runOnce();
			expect([...withEntry.queue.jobs.values()][0]?.organizationId).toBe(
				'org-worklist',
			);

			const unknown = setup(
				dir,
				fakeOrthanc(
					{ s1: { accession: 'ACC-9', instances: 1, ae: 'UNKNOWN' } },
					[stable(1)],
				),
			);
			await unknown.follower.runOnce();
			expect([...unknown.queue.jobs.values()][0]?.organizationId).toBeNull();
		});
	});

	it('emits once per stable state and marks a later arrival as an update', async () => {
		await withWorklist({}, async (dir) => {
			const studies = { s1: { accession: 'A', instances: 1 } };
			const changes = [stable(1)];
			const orthanc = fakeOrthanc(studies, changes);
			const { follower, queue } = setup(dir, orthanc);
			expect(await follower.runOnce()).toBe(1);

			// The study is sent again: stable once more, nothing was added.
			changes.push(stable(2));
			expect(await follower.runOnce()).toBe(0);

			// Instances arrive later.
			studies.s1.instances = 4;
			changes.push(stable(3));
			expect(await follower.runOnce()).toBe(1);
			const events = [...queue.jobs.values()];
			expect(events.map((e) => [e.update, e.instanceCount])).toEqual([
				[false, 2],
				[true, 5],
			]);
		});
	});

	it('resumes from its saved position after a restart', async () => {
		await withWorklist({}, async (dir) => {
			const state = memoryEventsState();
			const queue = memoryQueue();
			const changes = [stable(1)];
			const orthanc = fakeOrthanc({ s1: { instances: 1 } }, changes);
			await setup(dir, orthanc, state, queue).follower.runOnce();
			expect(await state.getSince()).toBe(1);

			// A new process: same state, the new change is read, nothing is re-emitted.
			changes.push(stable(2));
			expect(await setup(dir, orthanc, state, queue).follower.runOnce()).toBe(
				0,
			);
			expect(queue.jobs.size).toBe(1);
			expect(await state.getSince()).toBe(2);
		});
	});

	it('loses nothing when a crash falls between the queue and the record', async () => {
		await withWorklist({}, async (dir) => {
			const state = memoryEventsState();
			const queue = memoryQueue();
			const orthanc = fakeOrthanc({ s1: { instances: 1 } }, [stable(1)]);
			let crash = true;
			const flaky = {
				...state,
				setEmitted: async (uid: string, count: number) => {
					if (crash) throw new Error('crash');
					await state.setEmitted(uid, count);
				},
			};
			await expect(
				setup(dir, orthanc, flaky, queue).follower.runOnce(),
			).rejects.toThrow('crash');
			expect(await state.getSince()).toBe(0);
			crash = false;
			// Replayed after the restart: the same eventId, so one job.
			await setup(dir, orthanc, flaky, queue).follower.runOnce();
			expect(queue.jobs.size).toBe(1);
			expect([...queue.jobs.values()][0]?.update).toBe(false);
		});
	});

	it('keeps its position when Orthanc or the queue fails', async () => {
		await withWorklist({}, async (dir) => {
			let down = true;
			const state = memoryEventsState();
			const orthanc = fakeOrthanc({ s1: { instances: 1 } }, [stable(1)], {
				failOn: () => down,
			});
			const { follower, queue } = setup(dir, orthanc, state);
			await expect(follower.runOnce()).rejects.toThrow();
			expect(await state.getSince()).toBe(0);
			down = false;
			expect(await follower.runOnce()).toBe(1);
			expect(queue.jobs.size).toBe(1);
		});
	});

	it('keeps polling after a failed read, and picks up again after a stop', async () => {
		await withWorklist({}, async (dir) => {
			const changes = [stable(1)];
			let down = true;
			const orthanc = fakeOrthanc(
				{ s1: { accession: 'A', instances: 1 } },
				changes,
				{ failOn: () => down },
			);
			const { state, queue } = setup(dir, orthanc);
			let passes = 0;
			let drained = Promise.withResolvers<void>();
			const follower = createFollower({
				orthanc,
				state,
				events: createStudyEvents({
					queue: queue.queue,
					state,
					now: () => new Date('2026-12-14T15:00:00Z'),
				}),
				organizations: createOrganizationResolver({
					worklistDirectory: dir,
					aeOrganizations: {},
				}),
				sleep: async () => {
					passes += 1;
					if (passes === 1) down = false;
					else drained.resolve();
					await Bun.sleep(1);
				},
			});

			follower.start();
			await drained.promise;
			await follower.stop();
			expect(queue.jobs.size).toBe(1);
			expect(await state.getSince()).toBe(1);

			// Stopped: nothing is read until it is started again.
			changes.push(stable(2));
			const before = passes;
			await Bun.sleep(5);
			expect(passes).toBe(before);

			drained = Promise.withResolvers<void>();
			follower.start();
			await drained.promise;
			await follower.stop();
			expect(await state.getSince()).toBe(2);
		});
	});

	it('starts over when the change numbering restarts', async () => {
		await withWorklist({}, async (dir) => {
			const state = memoryEventsState();
			await state.setSince(500);
			const orthanc = fakeOrthanc({ s1: { instances: 1 } }, [stable(1)], {
				last: () => 1,
			});
			const { follower, queue } = setup(dir, orthanc, state);
			expect(await follower.runOnce()).toBe(1);
			expect(queue.jobs.size).toBe(1);
		});
	});

	it('skips a study that Orthanc no longer has', async () => {
		await withWorklist({}, async (dir) => {
			const { follower, queue } = setup(dir, fakeOrthanc({}, [stable(1)]));
			expect(await follower.runOnce()).toBe(0);
			expect(queue.jobs.size).toBe(0);
		});
	});

	it('emits an import event through the same hook', async () => {
		const state = memoryEventsState();
		const queue = memoryQueue();
		const events = createStudyEvents({ queue: queue.queue, state });
		const draft = {
			organizationId: 'org-1',
			studyInstanceUid: UID,
			accessionNumber: null,
			source: 'import' as const,
			importId: 'imp-1',
			dicomPatient: { id: 'P', name: null, birthDate: null, sex: null },
			modalities: ['MR'],
			studyDate: null,
			description: null,
			seriesCount: 1,
			instanceCount: 3,
		};
		expect(await events.emit(draft, 'imp-1')).toBe('emitted');
		expect(await events.emit(draft, 'imp-1')).toBe('unchanged');
		expect([...queue.jobs.values()][0]?.source).toBe('import');
	});
});

describe('dicomDate', () => {
	it('formats a full date and refuses the rest', () => {
		expect(dicomDate('19800203')).toBe('1980-02-03');
		expect(dicomDate('')).toBeNull();
		expect(dicomDate('1980')).toBeNull();
		expect(dicomDate(undefined)).toBeNull();
	});
});
