import { describe, expect, it } from 'bun:test';
import {
	accessionNumberProblem,
	assertAccessionNumber,
	InvalidAccessionNumberError,
	isAccessionNumber,
} from './accession';

describe('accession numbers (DICOM SH, at most 16 characters)', () => {
	it('accepts printable ASCII up to 16 characters', () => {
		for (const ok of [
			'A',
			'ACC-2026-0001',
			'1234567890123456',
			'a b/c_d.e:f',
		]) {
			expect(isAccessionNumber(ok)).toBe(true);
		}
	});

	it('names why a value is refused', () => {
		expect(accessionNumberProblem(12)).toBe('not-a-string');
		expect(accessionNumberProblem('')).toBe('empty');
		expect(accessionNumberProblem('1234567890123456X')).toBe('too-long');
		expect(accessionNumberProblem('A\\B')).toBe('forbidden-character');
		expect(accessionNumberProblem('A\u0000B')).toBe('forbidden-character');
		expect(accessionNumberProblem('café')).toBe('forbidden-character');
		expect(accessionNumberProblem(' A')).toBe('surrounding-space');
		expect(accessionNumberProblem('A ')).toBe('surrounding-space');
	});

	it('asserts with a typed error', () => {
		expect(() => assertAccessionNumber('ok')).not.toThrow();
		expect(() => assertAccessionNumber('A\\B')).toThrow(
			InvalidAccessionNumberError,
		);
	});
});
