import type { ViewerMeasurement } from './types';

function round(value: number): string {
	return (Math.round(value * 10) / 10).toString();
}

/** The value as a reader says it: « 12.3 mm », « 45.0° », « 37 HU ± 12 ». */
export function formatMeasurement(
	measurement: Pick<ViewerMeasurement, 'kind' | 'value' | 'unit' | 'stdDev'>,
): string {
	const { kind, value, unit, stdDev } = measurement;
	if (kind === 'angle') return `${round(value)}°`;
	if (kind === 'length') return `${round(value)} ${unit}`;
	const mean = `${round(value)}${unit ? ` ${unit}` : ''}`;
	return stdDev === undefined ? mean : `${mean} ± ${round(stdDev)}`;
}
