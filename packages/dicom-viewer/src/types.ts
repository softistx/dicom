import type { ReactNode } from 'react';

/** What the ticket getter may return: the opaque ticket, or the ticket with its expiry. */
export type TicketValue =
	string | { ticket: string; expiresAt?: string | number | Date };

/**
 * Why the viewer asks for a ticket: `initial` (none held yet), `expiring`
 * (the held one is about to expire) or `rejected` (the relay answered 401).
 * `previous` is the ticket being replaced, so the app can revoke it.
 */
export interface TicketRequest {
	reason: 'initial' | 'expiring' | 'rejected';
	previous?: string;
}

/**
 * Returns a ticket for the studies shown. The viewer calls it again, once, when
 * the relay answers 401 (a ticket expired or revoked), and never in parallel.
 * The ticket is relayed as the `X-Dicom-Ticket` header.
 */
export type TicketGetter = (request: TicketRequest) => Promise<TicketValue>;

/** One study to show: the current one first, then its priors. */
export interface ViewerStudy {
	studyInstanceUid: string;
	/** Shown in the priors list (for example « Chest CT, 12 Mar 2026 »). */
	label?: string;
	/** Marks the study the viewer opens on. Defaults to the first one. */
	current?: boolean;
}

/** The references of the image marked as a key image (contract: `onKeyImage`). */
export interface KeyImage {
	studyInstanceUid: string;
	seriesInstanceUid: string;
	sopInstanceUid: string;
	/** 1-based frame number inside the instance. */
	frame: number;
}

/** A measurement kept by the viewer; the shape is filled by the measurement tools (slice 15). */
export interface ViewerMeasurement {
	id: string;
	kind: 'length' | 'angle' | 'roi';
	studyInstanceUid: string;
	seriesInstanceUid: string;
	sopInstanceUid: string;
	frame: number;
	value: number;
	unit: string;
}

/** A failure the viewer could not recover from (after one ticket renewal). */
export interface ViewerError {
	code: 'ticket' | 'forbidden' | 'not-found' | 'network' | 'decode' | 'unknown';
	message: string;
	/** The request that failed, without its ticket. */
	url?: string;
	status?: number;
}

/** The viewer's texts, English by default; the app passes its own language. */
export interface ViewerMessages {
	series: string;
	priors: string;
	noPriors: string;
	scroll: string;
	tools: string;
	image: string;
	slice: string;
	previousSlice: string;
	nextSlice: string;
	keyImage: string;
	keyImageMarked: string;
	loading: string;
	lowQuality: string;
	retry: string;
	details: string;
	unavailableTitle: string;
	ticketExpired: string;
	forbidden: string;
	notFound: string;
	network: string;
	decode: string;
	empty: string;
	readOnly: string;
	viewport: string;
	studies: string;
}

export interface DicomViewerProps {
	/** The app's DICOMweb relay route (a path or an absolute URL), without a trailing slash. */
	dicomWebRoot: string;
	getTicket: TicketGetter;
	/** The study to open and its priors. */
	studies: readonly ViewerStudy[];
	onKeyImage?: (keyImage: KeyImage) => void;
	/** Called with every measurement kept; wired by the measurement tools (slice 15). */
	onMeasurementsChange?: (measurements: readonly ViewerMeasurement[]) => void;
	onError?: (error: ViewerError) => void;
	/** Viewing tools only: no measurement, no key image. */
	readOnly?: boolean;
	/** Host content above the viewer (patient and exam identity, the report action). */
	header?: ReactNode;
	messages?: Partial<ViewerMessages>;
	className?: string;
}
