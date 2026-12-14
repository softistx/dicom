import { describe, expect, test } from 'bun:test';
import { type AnnotationLike, toMeasurement } from './measurements';

const context = {
	studyInstanceUid: 'study',
	seriesInstanceUid: 'series',
	images: [
		{ imageId: 'img-1', sopInstanceUid: 'sop-1', frame: 1 },
		{ imageId: 'img-2', sopInstanceUid: 'sop-2', frame: 3 },
	],
};

const annotation = (
	toolName: string,
	stats: Record<string, unknown>,
	imageId = 'img-2',
): AnnotationLike => ({
	annotationUID: 'uid',
	metadata: { toolName, referencedImageId: imageId },
	data: { cachedStats: { 'target-1': stats } },
});

describe('toMeasurement', () => {
	test('a length is in millimetres with its image references', () => {
		expect(
			toMeasurement(
				annotation('Length', { length: 42.5, unit: 'mm' }),
				context,
			),
		).toEqual({
			id: 'uid',
			kind: 'length',
			studyInstanceUid: 'study',
			seriesInstanceUid: 'series',
			sopInstanceUid: 'sop-2',
			frame: 3,
			value: 42.5,
			unit: 'mm',
		});
	});

	test('an angle is in degrees', () => {
		expect(
			toMeasurement(annotation('Angle', { angle: 90 }), context),
		).toMatchObject({
			kind: 'angle',
			value: 90,
			unit: 'deg',
		});
	});

	test('an ellipse reports its mean, unit and standard deviation', () => {
		expect(
			toMeasurement(
				annotation('EllipticalROI', {
					mean: 35,
					stdDev: 4,
					modalityUnit: 'HU',
				}),
				context,
			),
		).toMatchObject({ kind: 'roi', value: 35, unit: 'HU', stdDev: 4 });
	});

	test('skips what is not a finished measurement of the series', () => {
		expect(
			toMeasurement(
				annotation('Angle', { angle: 'Incomplete Angle' }),
				context,
			),
		).toBeNull();
		expect(toMeasurement(annotation('Length', {}), context)).toBeNull();
		expect(
			toMeasurement(annotation('Probe', { length: 1 }), context),
		).toBeNull();
		expect(
			toMeasurement(annotation('Length', { length: 1 }, 'other'), context),
		).toBeNull();
		expect(
			toMeasurement({ metadata: { toolName: 'Length' } }, context),
		).toBeNull();
	});
});
