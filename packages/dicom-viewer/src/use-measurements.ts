import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { LoadedSeries, SeriesSummary } from './dicomweb';
import { formatMeasurement } from './format-measure';
import { type AnnotationLike, toMeasurement } from './measurements';
import type { LabelAnchor } from './stack-events';
import type { DicomViewerProps, ViewerMeasurement } from './types';

/** The measurements of the series on screen, reported to the host as they change. */
export function useMeasurements(
	onMeasurementsChange: DicomViewerProps['onMeasurementsChange'],
) {
	const onMeasurementsRef = useRef(onMeasurementsChange);
	onMeasurementsRef.current = onMeasurementsChange;
	const [measures, setMeasures] = useState<readonly ViewerMeasurement[]>([]);

	const collect = (
		annotations: AnnotationLike[],
		summary: SeriesSummary,
		loaded: LoadedSeries,
	): void => {
		const context = {
			studyInstanceUid: summary.studyInstanceUid,
			seriesInstanceUid: summary.seriesInstanceUid,
			images: loaded.images,
		};
		const next = annotations.flatMap((item) => {
			const measurement = toMeasurement(item, context);
			return measurement ? [measurement] : [];
		});
		setMeasures(next);
		onMeasurementsRef.current?.(next);
	};

	const forget = useCallback(() => {
		setMeasures([]);
		onMeasurementsRef.current?.([]);
	}, []);

	return { measures, collect, forget };
}

/** The measurements belong to the series on screen. */
export function useForgetMeasurements(
	activeSeries: string | null,
	forget: () => void,
): void {
	useEffect(() => {
		return () => forget();
	}, [activeSeries, forget]);
}

/** The text of each measurement, at the place the image shows it. */
export function useMeasureLabels(
	anchors: readonly LabelAnchor[],
	measures: readonly ViewerMeasurement[],
) {
	return useMemo(
		() =>
			anchors.flatMap((anchor) => {
				const measure = measures.find((item) => item.id === anchor.id);
				return measure ? [{ ...anchor, text: formatMeasurement(measure) }] : [];
			}),
		[anchors, measures],
	);
}
