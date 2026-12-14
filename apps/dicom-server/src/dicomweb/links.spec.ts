// biome-ignore-all lint/style/useNamingConvention: DICOM JSON keys (BulkDataURI, tags)
import { describe, expect, it } from 'bun:test';
import { gatewayLink, rewriteLinks } from './links';

const S = '1.2.3';
describe('gatewayLink', () => {
	it('moves an Orthanc link under the gateway prefix', () => {
		expect(
			gatewayLink(
				`http://orthanc:8042/dicom-web/studies/${S}/series/1.1/instances/1.1.1/bulk/7fe00010`,
			),
		).toBe(
			`/v1/dicomweb/studies/${S}/series/1.1/instances/1.1.1/bulk/7fe00010`,
		);
		expect(gatewayLink(`/dicom-web/studies/${S}`)).toBe(
			`/v1/dicomweb/studies/${S}`,
		);
	});
	it('refuses anything outside the root or with an escape', () => {
		for (const link of [
			'http://evil.example/other/x',
			'http://orthanc:8042/instances/abc',
			'http://orthanc:8042/dicom-web/../system',
			'http://orthanc:8042/dicom-web/studies/%2e%2e/x',
			'http://orthanc:8042/dicom-web/studies/1?x=1',
			'http://orthanc:8042/dicom-web/',
			'http://orthanc:8042',
			'',
		])
			expect(gatewayLink(link)).toBeUndefined();
	});
});

describe('rewriteLinks', () => {
	it('rewrites nested BulkDataURI and RetrieveURL, and drops foreign links', () => {
		const doc = [
			{
				'00081190': {
					vr: 'UR',
					Value: [`http://orthanc:8042/dicom-web/studies/${S}`],
				},
				'7FE00010': {
					vr: 'OB',
					BulkDataURI: `http://orthanc:8042/dicom-web/studies/${S}/bulk/7fe00010`,
				},
				'00540016': {
					vr: 'SQ',
					Value: [{ '00091001': { vr: 'OB', BulkDataURI: 'http://other/x' } }],
				},
			},
		];
		rewriteLinks(doc);
		const text = JSON.stringify(doc);
		expect(text).not.toContain('orthanc:8042');
		expect(text).not.toContain('other/x');
		expect(doc[0]?.['00081190']?.Value).toEqual([`/v1/dicomweb/studies/${S}`]);
		expect(doc[0]?.['7FE00010']?.BulkDataURI).toBe(
			`/v1/dicomweb/studies/${S}/bulk/7fe00010`,
		);
	});
});

describe('rewriteLinks depth', () => {
	it('refuses a value nested deeper than the walk', () => {
		let deep: unknown = {
			['BulkDataURI']: 'http://orthanc:8042/dicom-web/studies/1/bulk/a',
		};
		for (let i = 0; i < 40; i++) deep = { child: [deep] };
		expect(rewriteLinks(deep)).toBe(false);
	});
});
