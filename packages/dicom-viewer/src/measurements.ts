import type { SeriesImage } from './dicomweb';
import type { ViewerMeasurement } from './types';

/** The part of a Cornerstone annotation the viewer reads. */
export interface AnnotationLike {
	annotationUID?: string | undefined;
	metadata?:
		| { toolName?: string | undefined; referencedImageId?: string | undefined }
		| undefined;
	data?:
		| { cachedStats?: Record<string, Record<string, unknown>> | undefined }
		| undefined;
}

export interface MeasurementContext {
	studyInstanceUid: string;
	seriesInstanceUid: string;
	images: readonly SeriesImage[];
}

const KINDS = new Map<string, ViewerMeasurement['kind']>([
	['Length', 'length'],
	['Angle', 'angle'],
	['EllipticalROI', 'roi'],
]);

/** Cornerstone tool names the viewer keeps measurements of. */
export const MEASURE_TOOL_NAMES = [...KINDS.keys()];

function numeric(value: unknown): number | null {
	return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function stat(
	kind: ViewerMeasurement['kind'],
	stats: Record<string, unknown>,
): { value: number; unit: string; stdDev?: number } | null {
	if (kind === 'length') {
		const value = numeric(stats['length']);
		return value === null
			? null
			: {
					value,
					unit: typeof stats['unit'] === 'string' ? stats['unit'] : 'mm',
				};
	}
	if (kind === 'angle') {
		const value = numeric(stats['angle']);
		return value === null ? null : { value, unit: 'deg' };
	}
	const value = numeric(stats['mean']);
	if (value === null) return null;
	const stdDev = numeric(stats['stdDev']);
	const unit =
		typeof stats['modalityUnit'] === 'string' ? stats['modalityUnit'] : '';
	return stdDev === null ? { value, unit } : { value, unit, stdDev };
}

/**
 * Turns an annotation into the measurement the host receives, or null when it is not
 * a measurement the viewer reports (another tool, still being drawn, no stats yet,
 * an image outside the series).
 */
export function toMeasurement(
	annotation: AnnotationLike,
	context: MeasurementContext,
): ViewerMeasurement | null {
	const kind = KINDS.get(annotation.metadata?.toolName ?? '');
	const id = annotation.annotationUID;
	const imageId = annotation.metadata?.referencedImageId;
	if (!kind || !id || !imageId) return null;
	const image = context.images.find((item) => item.imageId === imageId);
	if (!image) return null;
	const stats = Object.values(annotation.data?.cachedStats ?? {})[0];
	const result = stats ? stat(kind, stats) : null;
	if (!result) return null;
	return {
		id,
		kind,
		studyInstanceUid: context.studyInstanceUid,
		seriesInstanceUid: context.seriesInstanceUid,
		sopInstanceUid: image.sopInstanceUid,
		frame: image.frame,
		...result,
	};
}
