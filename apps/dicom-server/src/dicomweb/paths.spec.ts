import { describe, expect, it } from 'bun:test';
import { parseDicomwebPath } from './paths';
import { sanitizeQido } from './query';

const S = '1.2.3';
const X = '1.2.3.4';
const I = '1.2.3.4.5';

describe('parseDicomwebPath', () => {
	it('parses the served families', () => {
		expect(parseDicomwebPath('studies')).toMatchObject({
			kind: 'qido',
			level: 'studies',
		});
		expect(parseDicomwebPath(`studies/${S}/series`)).toMatchObject({
			kind: 'qido',
			study: S,
		});
		expect(
			parseDicomwebPath(`studies/${S}/series/${X}/instances`),
		).toMatchObject({
			kind: 'qido',
			level: 'instances',
			orthancPath: `/dicom-web/studies/${S}/series/${X}/instances`,
		});
		expect(parseDicomwebPath(`studies/${S}/metadata`)).toMatchObject({
			kind: 'wado',
		});
		expect(
			parseDicomwebPath(`studies/${S}/series/${X}/instances/${I}/frames/1,2`),
		).toMatchObject({
			kind: 'wado',
			orthancPath: `/dicom-web/studies/${S}/series/${X}/instances/${I}/frames/1,2`,
		});
		expect(
			parseDicomwebPath(
				`studies/${S}/series/${X}/instances/${I}/frames/1/rendered`,
			),
		).toMatchObject({ kind: 'wado' });
		expect(
			parseDicomwebPath(
				`studies/${S}/series/${X}/instances/${I}/bulkdata/7fe00010`,
			),
		).toMatchObject({ kind: 'wado' });
		expect(parseDicomwebPath(`studies/${S}/archive`)).toEqual({
			kind: 'archive',
			study: S,
		});
	});

	it('refuses everything else', () => {
		for (const path of [
			'',
			'/',
			'studies/',
			`studies/${S}`,
			`studies/${S}/`,
			`studies//series`,
			`studies/${S}/../${X}/metadata`,
			`studies/${S}/./metadata`,
			`studies/%2e%2e/metadata`,
			`studies/${S}%2Fseries/metadata`,
			`studies/${S}\\..\\metadata`,
			`studies/not-a-uid/metadata`,
			`studies/${S}/series/${X}`,
			`studies/${S}/series/${X}/instances/${I}`,
			`studies/${S}/series/${X}/instances/${I}/frames/0`,
			`studies/${S}/series/${X}/instances/${I}/frames/1;2`,
			`studies/${S}/series/${X}/instances/${I}/bulkdata`,
			`studies/${S}/series/${X}/instances/${I}/bulkdata/../../x`,
			`studies/${S}/series/${X}/instances/${I}/bulkdata/a.b`,
			`studies/${S}/series/${X}/instances/${I}/other`,
			`studies/${S}/other`,
			`series`.concat('/', X),
			'instances/1',
			'../studies',
			'system',
			`studies/${S}/delete`,
			`studies/${'1'.repeat(65)}/metadata`,
		])
			expect(parseDicomwebPath(path)).toBeUndefined();
	});
});

describe('sanitizeQido', () => {
	const parse = (query: string) => sanitizeQido(new URLSearchParams(query));

	it('keeps paging, fuzzy, includefield and matching attributes', () => {
		const q = parse(
			'limit=10&offset=5&fuzzymatching=true&includefield=00080060,all&PatientID=A1&00100010=Test*',
		);
		expect(q).toMatchObject({ ok: true, limit: 10, offset: 5 });
		expect(q.ok && q.params).toEqual([
			['fuzzymatching', 'true'],
			['includefield', '00080060,all'],
			['PatientID', 'A1'],
			['00100010', 'Test*'],
		]);
	});

	it('never lets the client choose the study', () => {
		const q = parse('StudyInstanceUID=9.9&0020000D=8.8&studyinstanceuid=7.7');
		expect(q.ok && q.params).toEqual([]);
		expect(q.studies).toEqual(['9.9', '8.8', '7.7']);
	});

	it('refuses malformed parameters', () => {
		for (const q of [
			'limit=abc',
			'fuzzymatching=maybe',
			'includefield=../x',
			'bad%20key=1',
			'PatientID=a%0d%0ax',
			`PatientID=${'x'.repeat(300)}`,
			'a/b=1',
		])
			expect(parse(q).ok).toBe(false);
	});
});
