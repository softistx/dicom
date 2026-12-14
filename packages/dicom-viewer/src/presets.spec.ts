import { describe, expect, test } from 'bun:test';
import { CT_PRESETS, matchPreset, presetsFor } from './presets';

describe('presets', () => {
	test('CT has the six reading presets, other modalities none', () => {
		expect(CT_PRESETS.map((preset) => preset.id)).toEqual([
			'lung',
			'bone',
			'brain',
			'softTissue',
			'mediastinum',
			'abdomen',
		]);
		expect(presetsFor('CT')).toBe(CT_PRESETS);
		expect(presetsFor('MR')).toEqual([]);
		expect(presetsFor(undefined)).toEqual([]);
	});

	test('a window matches a preset within rounding, else it is custom', () => {
		expect(matchPreset({ width: 1500, center: -600 })).toBe('lung');
		expect(matchPreset({ width: 401, center: 40 })).toBe('softTissue');
		expect(matchPreset({ width: 400, center: 100 })).toBeNull();
		expect(matchPreset(null)).toBeNull();
	});
});
