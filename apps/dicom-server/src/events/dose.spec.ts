// biome-ignore-all lint/style/useNamingConvention: Orthanc's REST JSON names its fields in PascalCase
import { describe, expect, it } from 'bun:test';
import type { DoseReportEvent } from '../../../../packages/dicom/src/dose';
import { createOrthancClient } from '../orthanc';
import {
	createDoseReports,
	type DoseEventQueue,
	memoryDoseState,
} from './dose-reports';
import { isRdsr, parseRdsr } from './rdsr';
import {
	container,
	ctReport,
	fluoroReport,
	num,
	type Report,
	toTags,
} from './rdsr-fixtures';
import type { StudyDraft } from './study-events';

describe('parseRdsr', () => {
	it('reads a CT report: CTDIvol max, DLP total, events, device and time', () => {
		const values = parseRdsr(toTags(ctReport()));
		expect(values.modality).toBe('CT');
		expect(values.ctdiVolMaxMGy).toBe(12.5);
		expect(values.dlpTotalMGyCm).toBe(750);
		expect(values.dapTotalGyCm2).toBeNull();
		expect(values.fluoroscopyTimeSeconds).toBeNull();
		expect(values.deviceSerial).toBe('SN-TEST-0042');
		expect(values.reportedAt).toBe('2026-12-14T15:30:05.000Z');
		expect(values.irradiationEvents).toEqual([
			{
				uid: '1.2.826.0.1.3680043.10.1139.3.1',
				acquisitionType: 'Spiral Acquisition',
				ctdiVolMGy: 12.5,
				dlpMGyCm: 450,
				dapGyCm2: null,
			},
			{
				uid: '1.2.826.0.1.3680043.10.1139.3.2',
				acquisitionType: 'Sequenced Acquisition',
				ctdiVolMGy: 9.8,
				dlpMGyCm: 300,
				dapGyCm2: null,
			},
		]);
	});

	it('reads a fluoroscopy report: DAP converted from Gy.m2 to Gy.cm2, fluoroscopy time, events', () => {
		const values = parseRdsr(toTags(fluoroReport()));
		expect(values.modality).toBeNull();
		expect(values.dapTotalGyCm2).toBe(125);
		expect(values.fluoroscopyTimeSeconds).toBe(312.5);
		expect(values.ctdiVolMaxMGy).toBeNull();
		expect(values.dlpTotalMGyCm).toBeNull();
		expect(values.irradiationEvents.map((e) => e.dapGyCm2)).toEqual([100, 25]);
		expect(values.irradiationEvents.map((e) => e.acquisitionType)).toEqual([
			'Fluoroscopy',
			'Stationary Acquisition',
		]);
	});

	it('falls back to the sum of the events when the accumulated totals are absent', () => {
		const ct = ctReport({
			content: ctReport().content.filter((c) => c.code !== '113811'),
		});
		expect(parseRdsr(toTags(ct)).dlpTotalMGyCm).toBe(750);
		const fluoro = fluoroReport({
			content: fluoroReport().content.filter((c) => c.code !== '113702'),
		});
		const values = parseRdsr(toTags(fluoro));
		expect(values.dapTotalGyCm2).toBe(125);
		expect(values.fluoroscopyTimeSeconds).toBeNull();
	});

	it('converts other units and drops values it cannot convert', () => {
		const report: Report = ctReport({
			content: [
				container(
					'113811',
					'CT Accumulated Dose Data',
					num('113813', 'CT Dose Length Product Total', '1.5', 'Gy.cm'),
				),
				container(
					'113702',
					'Accumulated X-Ray Dose Data',
					num('113722', 'Dose Area Product Total', '40', 'dGy.cm2'),
					num('113730', 'Total Fluoro Time', '2', 'min'),
				),
				container(
					'113819',
					'CT Acquisition',
					num('113830', 'Mean CTDIvol', '1', 'furlong'),
				),
			],
		});
		const values = parseRdsr(toTags(report));
		expect(values.dlpTotalMGyCm).toBe(1500);
		expect(values.dapTotalGyCm2).toBe(4);
		expect(values.fluoroscopyTimeSeconds).toBe(120);
		expect(values.ctdiVolMaxMGy).toBeNull();
	});

	it('ignores an empty numeric value and a half DAP total', () => {
		const report: Report = fluoroReport({
			content: [
				container(
					'113702',
					'Accumulated X-Ray Dose Data',
					num('113722', 'Dose Area Product Total', '', 'Gy.m2'),
					num('113726', 'Fluoro Dose Area Product Total', '0.5', 'Gy.cm2'),
				),
				...fluoroReport().content.slice(1),
			],
		});
		const values = parseRdsr(toTags(report));
		// Total empty and only one half: rebuilt from the two events (100 + 25).
		expect(values.dapTotalGyCm2).toBe(125);
	});

	it('survives a report with no content and recognises RDSRs by SOP class', () => {
		expect(isRdsr(toTags(ctReport()))).toBe(true);
		expect(isRdsr({ SOPClassUID: '1.2.840.10008.5.1.4.1.1.2' })).toBe(false);
		const values = parseRdsr({ SOPClassUID: '1.2.840.10008.5.1.4.1.1.88.67' });
		expect(values.irradiationEvents).toEqual([]);
		expect(values.reportedAt).toBeNull();
	});
});

const draft = (studyInstanceUid: string, modalities: string[]): StudyDraft => ({
	organizationId: 'org-1',
	studyInstanceUid,
	accessionNumber: 'ACC-1',
	source: 'modality',
	importId: null,
	dicomPatient: { id: 'P1', name: null, birthDate: null, sex: null },
	modalities,
	studyDate: null,
	description: null,
	seriesCount: 2,
	instanceCount: 3,
});

/** A fake Orthanc holding one study whose SR series holds the given instances' tags. */
function fakeOrthanc(instances: Record<string, Record<string, unknown>>) {
	return createOrthancClient({
		url: 'http://orthanc:8042',
		user: 'u',
		password: 'p',
		timeoutMs: 200,
		fetch: (async (input: string) => {
			const path = new URL(input).pathname;
			if (path === '/studies/s1/series') {
				return Response.json([
					{ MainDicomTags: { Modality: 'CT' }, Instances: ['img'] },
					{
						MainDicomTags: { Modality: 'SR' },
						Instances: Object.keys(instances),
					},
				]);
			}
			const tags = /^\/instances\/([^/]+)\/tags$/.exec(path);
			const found = tags ? instances[tags[1] ?? ''] : undefined;
			return found ? Response.json(found) : new Response('no', { status: 404 });
		}) as unknown as typeof fetch,
	});
}

function setup(instances: Record<string, Record<string, unknown>>) {
	const jobs = new Map<string, DoseReportEvent>();
	const queue: DoseEventQueue = {
		async add(data, { id }) {
			if (!jobs.has(id)) jobs.set(id, data);
		},
	};
	const reports = createDoseReports({
		orthanc: fakeOrthanc(instances),
		queue,
		state: memoryDoseState(),
		now: () => new Date('2026-12-14T16:00:00Z'),
	});
	return { reports, jobs };
}

const CT_UID = '1.2.826.0.1.3680043.10.1139.1';

describe('dose reports failures', () => {
	it('lets a queue failure through without recording the emission', async () => {
		const state = memoryDoseState();
		const reports = createDoseReports({
			orthanc: fakeOrthanc({ sr1: toTags(ctReport()) }),
			queue: {
				add: async () => {
					throw new Error('redis down');
				},
			},
			state,
		});
		await expect(
			reports.extract('s1', draft(CT_UID, ['CT', 'SR'])),
		).rejects.toThrow('redis down');
		expect(await state.getEmitted(CT_UID)).toBeNull();
	});

	it('lets an Orthanc failure other than not-found through', async () => {
		const orthanc = createOrthancClient({
			url: 'http://orthanc:8042',
			user: 'u',
			password: 'p',
			timeoutMs: 200,
			fetch: (async () =>
				new Response('x', { status: 503 })) as unknown as typeof fetch,
		});
		const reports = createDoseReports({
			orthanc,
			queue: { add: async () => undefined },
			state: memoryDoseState(),
		});
		await expect(
			reports.extract('s1', draft(CT_UID, ['CT'])),
		).rejects.toThrow();
	});
});

describe('dose reports', () => {
	it('emits the contract payload for a study with a CT RDSR, once', async () => {
		const { reports, jobs } = setup({ sr1: toTags(ctReport()) });
		expect(await reports.extract('s1', draft(CT_UID, ['CT', 'SR']))).toBe(
			'emitted',
		);
		const [event] = [...jobs.values()];
		expect(event).toMatchObject({
			organizationId: 'org-1',
			studyInstanceUid: CT_UID,
			accessionNumber: 'ACC-1',
			modality: 'CT',
			ctdiVolMaxMGy: 12.5,
			dlpTotalMGyCm: 750,
			dapTotalGyCm2: null,
			fluoroscopyTimeSeconds: null,
			deviceSerial: 'SN-TEST-0042',
			reportedAt: '2026-12-14T15:30:05.000Z',
		});
		expect(event?.irradiationEvents).toHaveLength(2);
		expect(await reports.extract('s1', draft(CT_UID, ['CT', 'SR']))).toBe(
			'unchanged',
		);
		expect(jobs.size).toBe(1);
	});

	it('names the first imaging modality for a fluoroscopy report', async () => {
		const { reports, jobs } = setup({ sr1: toTags(fluoroReport()) });
		await reports.extract('s1', draft('1.2.3', ['RF', 'SR']));
		const [event] = [...jobs.values()];
		expect(event?.modality).toBe('RF');
		expect(event?.dapTotalGyCm2).toBe(125);
		expect(event?.fluoroscopyTimeSeconds).toBe(312.5);
	});

	it('keeps the same eventId across a fresh process and a new one for a new report', async () => {
		const a = setup({ sr1: toTags(ctReport()) });
		const b = setup({ sr1: toTags(ctReport()) });
		await a.reports.extract('s1', draft(CT_UID, ['CT', 'SR']));
		await b.reports.extract('s1', draft(CT_UID, ['CT', 'SR']));
		expect([...a.jobs.keys()]).toEqual([...b.jobs.keys()]);
		const newer = ctReport({
			sopInstanceUid: '1.2.826.0.1.3680043.10.1139.2.9',
			contentTime: '160000',
		});
		const c = setup({ sr1: toTags(ctReport()), sr2: toTags(newer) });
		await c.reports.extract('s1', draft(CT_UID, ['CT', 'SR']));
		expect([...c.jobs.keys()]).not.toEqual([...a.jobs.keys()]);
		expect([...c.jobs.values()][0]?.reportedAt).toBe(
			'2026-12-14T16:00:00.000Z',
		);
	});

	it('reports "no dose data" for a study without an RDSR, and emits nothing', async () => {
		const other = { SOPClassUID: '1.2.840.10008.5.1.4.1.1.88.11' };
		const { reports, jobs } = setup({ sr1: other });
		expect(await reports.extract('s1', draft(CT_UID, ['CT', 'SR']))).toBe(
			'no-dose-data',
		);
		expect(await reports.extract('missing', draft(CT_UID, ['CT']))).toBe(
			'no-dose-data',
		);
		expect(jobs.size).toBe(0);
	});
});
