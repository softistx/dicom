// biome-ignore-all lint/style/useNamingConvention: DICOM JSON keys (Value) and HTTP header names are fixed by the standards

import type { TicketSession } from './ticket';
import type { ViewerError } from './types';

type DicomJsonValue = { vr?: string; Value?: unknown[] };
export type DicomJsonInstance = Record<string, DicomJsonValue | undefined>;

export class DicomWebError extends Error {
	constructor(readonly viewerError: ViewerError) {
		super(viewerError.message);
		this.name = 'DicomWebError';
	}
}

export function errorFromStatus(status: number, url: string): ViewerError {
	const code =
		status === 401
			? 'ticket'
			: status === 403
				? 'forbidden'
				: status === 404
					? 'not-found'
					: 'unknown';
	return { code, message: `HTTP ${status}`, status, url };
}

export interface SeriesSummary {
	studyInstanceUid: string;
	seriesInstanceUid: string;
	description: string;
	modality: string;
	number: number | null;
	/** Instances in the series (QIDO `NumberOfSeriesRelatedInstances`). */
	instanceCount: number | null;
}

export interface SeriesImage {
	sopInstanceUid: string;
	/** 1-based frame inside the instance. */
	frame: number;
	imageId: string;
}

const TAG = {
	studyUid: '0020000D',
	seriesUid: '0020000E',
	sopUid: '00080018',
	modality: '00080060',
	seriesDescription: '0008103E',
	seriesNumber: '00200011',
	instanceNumber: '00200013',
	numberOfInstances: '00201209',
	numberOfFrames: '00280008',
	sliceLocation: '00201041',
	imagePosition: '00200032',
} as const;

function first(instance: DicomJsonInstance, tag: string): unknown {
	return instance[tag]?.Value?.[0];
}

function text(instance: DicomJsonInstance, tag: string): string {
	const value = first(instance, tag);
	return typeof value === 'string' ? value : '';
}

function num(instance: DicomJsonInstance, tag: string): number | null {
	const value = first(instance, tag);
	const n = typeof value === 'number' ? value : Number(value);
	return Number.isFinite(n) && value !== undefined && value !== '' ? n : null;
}

export function absoluteRoot(root: string): string {
	const trimmed = root.replace(/\/+$/, '');
	if (/^https?:\/\//.test(trimmed)) return trimmed;
	const origin = typeof location === 'undefined' ? '' : location.origin;
	return `${origin}${trimmed.startsWith('/') ? '' : '/'}${trimmed}`;
}

async function getJson<T>(
	session: TicketSession,
	url: string,
	signal?: AbortSignal,
): Promise<T> {
	let response: Response;
	try {
		response = await session.fetch(url, {
			headers: { Accept: 'application/dicom+json' },
			...(signal ? { signal } : {}),
		});
	} catch (error) {
		if (signal?.aborted) throw error;
		throw new DicomWebError({
			code: 'network',
			message: error instanceof Error ? error.message : 'network error',
			url,
		});
	}
	if (response.status === 204) return [] as unknown as T;
	if (!response.ok)
		throw new DicomWebError(errorFromStatus(response.status, url));
	return (await response.json()) as T;
}

export async function fetchSeries(
	session: TicketSession,
	root: string,
	studyInstanceUid: string,
	signal?: AbortSignal,
): Promise<SeriesSummary[]> {
	const url = `${absoluteRoot(root)}/studies/${studyInstanceUid}/series`;
	const rows = await getJson<DicomJsonInstance[]>(session, url, signal);
	return rows
		.map((row) => ({
			studyInstanceUid,
			seriesInstanceUid: text(row, TAG.seriesUid),
			description: text(row, TAG.seriesDescription),
			modality: text(row, TAG.modality),
			number: num(row, TAG.seriesNumber),
			instanceCount: num(row, TAG.numberOfInstances),
		}))
		.filter((series) => series.seriesInstanceUid !== '')
		.sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
}

/** The slice order: instance number, then the position along z when present. */
function compareInstances(a: DicomJsonInstance, b: DicomJsonInstance): number {
	const byNumber =
		(num(a, TAG.instanceNumber) ?? 0) - (num(b, TAG.instanceNumber) ?? 0);
	if (byNumber !== 0) return byNumber;
	const za = Number(a[TAG.imagePosition]?.Value?.[2] ?? 0);
	const zb = Number(b[TAG.imagePosition]?.Value?.[2] ?? 0);
	return za - zb;
}

export function makeImageId(
	root: string,
	studyInstanceUid: string,
	seriesInstanceUid: string,
	sopInstanceUid: string,
	frame: number,
): string {
	return `wadors:${absoluteRoot(root)}/studies/${studyInstanceUid}/series/${seriesInstanceUid}/instances/${sopInstanceUid}/frames/${frame}`;
}

export interface LoadedSeries {
	images: SeriesImage[];
	/** imageId to DICOMweb JSON, to hand to Cornerstone's metadata store. */
	metadata: Map<string, DicomJsonInstance>;
}

export async function fetchSeriesImages(
	session: TicketSession,
	root: string,
	series: SeriesSummary,
	signal?: AbortSignal,
): Promise<LoadedSeries> {
	const url = `${absoluteRoot(root)}/studies/${series.studyInstanceUid}/series/${series.seriesInstanceUid}/metadata`;
	const instances = (
		await getJson<DicomJsonInstance[]>(session, url, signal)
	).sort(compareInstances);
	const images: SeriesImage[] = [];
	const metadata = new Map<string, DicomJsonInstance>();
	for (const instance of instances) {
		const sopInstanceUid = text(instance, TAG.sopUid);
		if (!sopInstanceUid) continue;
		const frames = Math.max(1, num(instance, TAG.numberOfFrames) ?? 1);
		for (let frame = 1; frame <= frames; frame += 1) {
			const imageId = makeImageId(
				root,
				series.studyInstanceUid,
				series.seriesInstanceUid,
				sopInstanceUid,
				frame,
			);
			images.push({ sopInstanceUid, frame, imageId });
			metadata.set(imageId, instance);
		}
	}
	return { images, metadata };
}
