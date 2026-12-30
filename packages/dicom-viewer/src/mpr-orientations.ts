import { Enums } from '@cornerstonejs/core';
import type { SeriesSummary } from './dicomweb';

const { OrientationAxis } = Enums;

/** The three planes, in the order the layout lists them: the large one first. */
export const MPR_PLANES = ['axial', 'coronal', 'sagittal'] as const;
export type MprPlane = (typeof MPR_PLANES)[number];

export type MprElements = Record<MprPlane, HTMLDivElement>;

export const ORIENTATION: Record<MprPlane, Enums.OrientationAxis> = {
	axial: OrientationAxis.AXIAL,
	coronal: OrientationAxis.CORONAL,
	sagittal: OrientationAxis.SAGITTAL,
};

/** A volume needs slices to resample: CT and MR with a handful of images. */
export function canReformat(series: SeriesSummary | undefined): boolean {
	if (!series) return false;
	return (
		['CT', 'MR'].includes(series.modality) && (series.instanceCount ?? 0) >= 3
	);
}
