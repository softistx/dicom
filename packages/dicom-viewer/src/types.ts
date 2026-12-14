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

/**
 * What the host receives when the reader marks a key image: the references of the image,
 * the window it was seen with and a PNG of the viewport as rendered (annotations and
 * measurement values included), ready to attach to a report.
 */
export interface KeyImage {
	studyInstanceUid: string;
	seriesInstanceUid: string;
	sopInstanceUid: string;
	/** 1-based frame number inside the instance. */
	frame: number;
	/** The window the image was seen with; omitted when the viewport had none (never a made-up 0). */
	windowCenter?: number;
	windowWidth?: number;
	/** The rendered viewport, `image/png`. */
	image: Blob;
}

/**
 * A measurement kept by the viewer. `length` is in mm (px when the series has no pixel
 * spacing), `angle` in degrees, `roi` is the mean of the ellipse in the modality's unit
 * (HU for CT) with its standard deviation.
 */
export interface ViewerMeasurement {
	id: string;
	kind: 'length' | 'angle' | 'roi';
	studyInstanceUid: string;
	seriesInstanceUid: string;
	sopInstanceUid: string;
	frame: number;
	value: number;
	unit: string;
	/** Standard deviation of an `roi`. */
	stdDev?: number;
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
	moreTools: string;
	windowLevel: string;
	zoom: string;
	pan: string;
	length: string;
	angle: string;
	roi: string;
	clearMeasures: string;
	navigation: string;
	measures: string;
	imageGroup: string;
	preset: string;
	presetCustom: string;
	presetLung: string;
	presetBone: string;
	presetBrain: string;
	presetSoftTissue: string;
	presetMediastinum: string;
	presetAbdomen: string;
	invert: string;
	reset: string;
	play: string;
	pause: string;
	image: string;
	slice: string;
	keyImage: string;
	keyImageMarked: string;
	keyImageFailed: string;
	download: string;
	downloadFailed: string;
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
	/** Title of the empty state shown in the stage when a study has no series. */
	emptyTitle: string;
	/** What the error state says when the cause has no sentence of its own. */
	unavailableDescription: string;
	/** The key images tab of the study panel. */
	keyImages: string;
	noKeyImages: string;
	readOnly: string;
	viewport: string;
	studies: string;
	modes: string;
	mpr: string;
	compare: string;
	axial: string;
	coronal: string;
	sagittal: string;
	priorStudy: string;
	comparing: string;
	syncView: string;
	noMeasures: string;
	deleteMeasure: string;
	showImage: string;
	mprUnavailable: string;
	compareUnavailable: string;
}

export interface DicomViewerProps {
	/** The app's DICOMweb relay route (a path or an absolute URL), without a trailing slash. */
	dicomWebRoot: string;
	getTicket: TicketGetter;
	/** The study to open and its priors. */
	studies: readonly ViewerStudy[];
	/** Called when the reader marks a key image. Absent or `readOnly`: no star is shown. */
	onKeyImage?: (keyImage: KeyImage) => void;
	/**
	 * Shows a download action. Called with the study on screen; the host mints a `download`
	 * ticket (the viewer never does) and starts the archive download itself. A rejection is
	 * reported through `onError`.
	 */
	onRequestDownload?: (studyInstanceUid: string) => void | Promise<void>;
	/** Called with every measurement kept, again whenever one is drawn, moved or removed. */
	onMeasurementsChange?: (measurements: readonly ViewerMeasurement[]) => void;
	onError?: (error: ViewerError) => void;
	/**
	 * Viewing tools only (scroll, window/level, presets, zoom, pan, invert, cine): no
	 * measurement, no key image. The download action stays when the host provides one.
	 */
	readOnly?: boolean;
	/** MPR planes for a CT or MR series. On unless `readOnly`; a read-only host may turn it on. */
	mpr?: boolean;
	/** Side-by-side comparison with a prior study. On unless `readOnly`, like `mpr`. */
	compare?: boolean;
	/** Host content above the viewer (patient and exam identity, the report action). */
	header?: ReactNode;
	/**
	 * `'dark'` draws the viewer frame (toolbar, panel, sheets) in the dark theme, whatever
	 * the host's theme, as a reading room. The default follows the host. The toolbar's
	 * More menu is portaled by the host's component library and keeps the host theme.
	 */
	chrome?: 'dark';
	messages?: Partial<ViewerMessages>;
	className?: string;
}
