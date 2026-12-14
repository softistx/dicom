// biome-ignore-all lint/style/useNamingConvention: DICOM keywords are PascalCase

import { describe, expect, it } from 'bun:test';
import { fitsBitDepth, planInstance } from './geometry';

const EXPLICIT = '1.2.840.10008.1.2.1';
const tags = {
	PhotometricInterpretation: 'MONOCHROME2',
	SamplesPerPixel: '1',
	Rows: '4',
	Columns: '4',
	BitsAllocated: '16',
	BitsStored: '12',
	HighBit: '11',
	PixelRepresentation: '0',
};

describe('planInstance', () => {
	it('plans an uncompressed grayscale instance', () => {
		const plan = planInstance({ ...tags, NumberOfFrames: '3' }, EXPLICIT);
		expect(plan).toEqual({
			ok: true,
			frames: 3,
			geometry: {
				rows: 4,
				columns: 4,
				samplesPerPixel: 1,
				bitsAllocated: 16,
				bitsStored: 12,
				signed: false,
				planarConfiguration: 0,
			},
		});
	});

	it('leaves what it cannot encode exactly as stored', () => {
		const reason = (t: object, syntax = EXPLICIT) => {
			const plan = planInstance(t, syntax);
			return plan.ok ? 'ok' : plan.reason;
		};
		expect(reason(tags, '1.2.840.10008.1.2.4.50')).toBe('source-compressed');
		expect(
			reason({ ...tags, PhotometricInterpretation: 'PALETTE COLOR' }),
		).toBe('photometric');
		expect(reason({ ...tags, SamplesPerPixel: '3' })).toBe('samples');
		expect(reason({ ...tags, Rows: '0' })).toBe('size');
		expect(reason({ ...tags, BitsAllocated: '32' })).toBe('bits');
		expect(reason({ ...tags, HighBit: '15' })).toBe('bits');
		expect(reason({ ...tags, NumberOfFrames: '99999' })).toBe('frames');
		expect(reason({ ...tags, NumberOfFrames: 'x' })).toBe('frames');
	});
});

describe('fitsBitDepth', () => {
	const geometry = (bitsStored: number, signed = false) => ({
		rows: 1,
		columns: 2,
		samplesPerPixel: 1,
		bitsAllocated: 16,
		bitsStored,
		signed,
		planarConfiguration: 0 as const,
	});
	it('accepts samples inside BitsStored and refuses the rest', () => {
		expect(fitsBitDepth(new Uint8Array([0xff, 0x0f, 0, 0]), geometry(12))).toBe(
			true,
		);
		expect(fitsBitDepth(new Uint8Array([0x00, 0x10, 0, 0]), geometry(12))).toBe(
			false,
		);
		// -1 as 16-bit two's complement fits a signed 12-bit sample only when sign-extended.
		expect(
			fitsBitDepth(new Uint8Array([0xff, 0xff, 0, 0]), geometry(12, true)),
		).toBe(true);
		expect(
			fitsBitDepth(new Uint8Array([0xff, 0x7f, 0, 0]), geometry(12, true)),
		).toBe(false);
	});
});
