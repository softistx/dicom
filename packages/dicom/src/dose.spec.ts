import { describe, expect, it } from 'bun:test';
import {
	consumeDoseReport,
	DOSE_REPORT_QUEUE,
	type DoseReportEvent,
	isDoseReportEvent,
} from './dose';

const event: DoseReportEvent = {
	eventId: 'd1',
	organizationId: null,
	studyInstanceUid: '1.2.3',
	accessionNumber: null,
	modality: 'CT',
	ctdiVolMaxMGy: 12.5,
	dlpTotalMGyCm: 750,
	dapTotalGyCm2: null,
	fluoroscopyTimeSeconds: null,
	irradiationEvents: [
		{
			uid: null,
			acquisitionType: 'Spiral Acquisition',
			ctdiVolMGy: 12.5,
			dlpMGyCm: 450,
			dapGyCm2: null,
		},
	],
	deviceSerial: null,
	reportedAt: '2026-12-14T15:30:05.000Z',
};

describe('dose-report event', () => {
	it('names the queue of the contract, without a colon', () => {
		expect(DOSE_REPORT_QUEUE).toBe('dicom-dose-report');
	});

	it('recognises a well-formed payload only', () => {
		expect(isDoseReportEvent(event)).toBe(true);
		expect(isDoseReportEvent({ ...event, ctdiVolMaxMGy: 'x' })).toBe(false);
		expect(isDoseReportEvent({ ...event, irradiationEvents: [{}] })).toBe(
			false,
		);
		expect(isDoseReportEvent({ ...event, reportedAt: null })).toBe(false);
		expect(isDoseReportEvent(null)).toBe(false);
	});

	it('hands valid jobs to the handler and refuses the rest', async () => {
		let run: ((job: { id: string; data: unknown }) => unknown) | undefined;
		const queue = {
			work: (handler: (job: { id: string; data: unknown }) => unknown) => {
				run = handler;
			},
		};
		const seen: string[] = [];
		consumeDoseReport(queue, (e) => {
			seen.push(e.eventId);
		});
		await run?.({ id: 'd1', data: event });
		expect(seen).toEqual(['d1']);
		await expect(
			Promise.resolve(run?.({ id: 'bad', data: { nope: true } })),
		).rejects.toThrow('not a dose-report event');
	});
});
