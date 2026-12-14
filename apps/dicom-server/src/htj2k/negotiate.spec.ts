import { describe, expect, it } from 'bun:test';
import { htj2kRequest, parseFrameRequest } from './negotiate';

const accept = (syntax: string, type = 'image/jphc') =>
	`multipart/related; type="${type}"; transfer-syntax=${syntax}`;

describe('htj2kRequest', () => {
	it('takes the three HTJ2K syntaxes on the two accepted media types', () => {
		for (const syntax of [
			'1.2.840.10008.1.2.4.201',
			'1.2.840.10008.1.2.4.202',
			'1.2.840.10008.1.2.4.203',
		]) {
			expect(htj2kRequest(accept(syntax))?.transferSyntax).toBe(syntax);
			expect(
				htj2kRequest(accept(syntax, 'application/octet-stream'))?.mediaType,
			).toBe('application/octet-stream');
		}
	});

	it('serves the original unless HTJ2K is the first choice', () => {
		const htj2k = accept('1.2.840.10008.1.2.4.202');
		expect(htj2kRequest(null)).toBeUndefined();
		expect(
			htj2kRequest('multipart/related; type="image/jpeg"'),
		).toBeUndefined();
		expect(htj2kRequest(accept('1.2.840.10008.1.2.4.90'))).toBeUndefined();
		expect(htj2kRequest(accept('*'))).toBeUndefined();
		expect(htj2kRequest(`${accept('*')}, ${htj2k};q=0.5`)).toBeUndefined();
		expect(htj2kRequest(`${accept('*')};q=0.1, ${htj2k}`)?.transferSyntax).toBe(
			'1.2.840.10008.1.2.4.202',
		);
		expect(htj2kRequest(`${htj2k};q=0`)).toBeUndefined();
		expect(
			htj2kRequest(accept('1.2.840.10008.1.2.4.202', 'image/jp2')),
		).toBeUndefined();
		expect(htj2kRequest('x'.repeat(600))).toBeUndefined();
	});
});

describe('parseFrameRequest', () => {
	const base =
		'/dicom-web/studies/1.2.3/series/1.2.3.4/instances/1.2.3.4.5/frames';
	it('refuses a repeated frame number', () => {
		expect(parseFrameRequest(`${base}/1,1`)).toBeUndefined();
	});

	it('reads the frames asked, 1-based, in order', () => {
		expect(parseFrameRequest(`${base}/3,1`)).toEqual({
			study: '1.2.3',
			series: '1.2.3.4',
			instance: '1.2.3.4.5',
			frames: [3, 1],
		});
	});
	it('refuses anything else', () => {
		expect(parseFrameRequest(`${base}/0`)).toBeUndefined();
		expect(parseFrameRequest(`${base}/1,,2`)).toBeUndefined();
		expect(
			parseFrameRequest('/dicom-web/studies/1.2.3/metadata'),
		).toBeUndefined();
		expect(parseFrameRequest(`${base}/1/../x`)).toBeUndefined();
	});
});
