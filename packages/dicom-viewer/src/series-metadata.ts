import { utilities as metadataUtilities } from '@cornerstonejs/metadata';
import type { DicomJsonInstance, LoadedSeries } from './dicomweb';

/** Hands the DICOMweb metadata of a series to Cornerstone, before its images are shown. */
export async function registerSeriesMetadata(
	series: LoadedSeries,
): Promise<void> {
	for (const [imageId, metadata] of series.metadata) {
		await metadataUtilities.addDicomWebInstance(
			imageId,
			metadata as DicomJsonInstance,
		);
	}
}
