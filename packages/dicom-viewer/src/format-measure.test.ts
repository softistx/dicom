import { expect, test } from 'bun:test';
import { formatMeasurement } from './format-measure';

test('a length reads in millimetres', () => {
	expect(formatMeasurement({ kind: 'length', value: 12.34, unit: 'mm' })).toBe(
		'12.3 mm',
	);
});

test('an angle reads in degrees', () => {
	expect(formatMeasurement({ kind: 'angle', value: 45, unit: 'deg' })).toBe(
		'45°',
	);
});

test('an ROI reads as mean and standard deviation', () => {
	expect(
		formatMeasurement({ kind: 'roi', value: 37.04, unit: 'HU', stdDev: 12.26 }),
	).toBe('37 HU ± 12.3');
});

test('an ROI with no unit or deviation stays short', () => {
	expect(formatMeasurement({ kind: 'roi', value: 5, unit: '' })).toBe('5');
});
