import { describe, expect, it } from 'bun:test';
import {
	consumeStudyReceived,
	isStudyReceivedEvent,
	STUDY_RECEIVED_QUEUE,
	type StudyReceivedEvent,
} from './events';

const event: StudyReceivedEvent = {
	eventId: 'e1',
	organizationId: null,
	studyInstanceUid: '1.2.3',
	accessionNumber: null,
	update: false,
	source: 'modality',
	importId: null,
	dicomPatient: { id: 'P', name: null, birthDate: null, sex: null },
	modalities: ['CT'],
	studyDate: null,
	description: null,
	seriesCount: 1,
	instanceCount: 2,
	receivedAt: '2026-12-14T15:00:00.000Z',
};

describe('study-received event', () => {
	it('names the queue of the contract', () => {
		expect(STUDY_RECEIVED_QUEUE).toBe('dicom-study-received');
	});

	it('recognises a well-formed payload only', () => {
		expect(isStudyReceivedEvent(event)).toBe(true);
		expect(isStudyReceivedEvent({ ...event, source: 'cd' })).toBe(false);
		expect(isStudyReceivedEvent({ ...event, instanceCount: -1 })).toBe(false);
		expect(isStudyReceivedEvent({ ...event, dicomPatient: null })).toBe(false);
		expect(isStudyReceivedEvent(null)).toBe(false);
	});

	it('hands valid jobs to the handler and refuses the rest', async () => {
		let run: ((job: { id: string; data: unknown }) => unknown) | undefined;
		const queue = {
			work: (handler: (job: { id: string; data: unknown }) => unknown) => {
				run = handler;
			},
		};
		const seen: string[] = [];
		consumeStudyReceived(queue, (e) => {
			seen.push(e.eventId);
		});
		await run?.({ id: 'e1', data: event });
		expect(seen).toEqual(['e1']);
		await expect(
			Promise.resolve(run?.({ id: 'bad', data: { nope: true } })),
		).rejects.toThrow('not a study-received event');
	});
});
