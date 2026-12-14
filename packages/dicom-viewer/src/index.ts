import { type ComponentType, type LazyExoticComponent, lazy } from 'react';
import type { DicomViewerProps } from './types';

export { defaultMessages } from './messages';
export type {
	DicomViewerProps,
	KeyImage,
	TicketGetter,
	TicketRequest,
	TicketValue,
	ViewerError,
	ViewerMeasurement,
	ViewerMessages,
	ViewerStudy,
} from './types';

/**
 * The viewer, loaded on demand: Cornerstone3D and its WASM codecs come in a chunk fetched
 * the first time this renders, never in the app's main bundle. Render it under `<Suspense>`.
 */
export const DicomViewer: LazyExoticComponent<ComponentType<DicomViewerProps>> =
	lazy(() => import('./viewer'));
