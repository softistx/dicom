import { describe, expect, it } from 'bun:test';
import type { StudyReceivedEvent } from '../../../../packages/dicom/src/events';
import {
	defineHtj2kQueue,
	HTJ2K_QUEUE,
	withTranscodeOnReceived,
} from './queue';

const event = {
	studyInstanceUid: '1.2.3',
	instanceCount: 7,
} as StudyReceivedEvent;

describe('transcode queue', () => {
	it('has a colon-free name of its own', () => {
		expect(HTJ2K_QUEUE).toBe('dicom-htj2k-transcode');
		expect(HTJ2K_QUEUE).not.toContain(':');
		expect(defineHtj2kQueue(1000).name).toBe(HTJ2K_QUEUE);
	});

	it('queues a job per study and instance count after the event', async () => {
		const order: string[] = [];
		const queue = withTranscodeOnReceived(
			{ add: async () => void order.push('event') },
			{
				add: async (data, options) =>
					void order.push(`job ${data.studyInstanceUid} ${options.id}`),
			},
		);
		await queue.add(event, { id: 'e1' });
		expect(order).toEqual(['event', 'job 1.2.3 1.2.3@7']);
	});

	it('never fails the event when the job cannot be queued', async () => {
		const queue = withTranscodeOnReceived(
			{ add: async () => 'added' },
			{
				add: async () => {
					throw new Error('redis down');
				},
			},
		);
		expect(await queue.add(event, { id: 'e1' })).toBe('added');
	});
});
