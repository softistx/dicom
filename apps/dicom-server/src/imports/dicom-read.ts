/**
 * A bounded reader for the top of a DICOM Part 10 file: enough to name the
 * study, the series, the instance and the patient of an uploaded file, and to
 * walk a dataset's top level for the patient-tag rewrite (dicom-rewrite.ts).
 *
 * Nothing here trusts a length: every read is checked against the buffer and a
 * nested sequence is followed to a fixed depth, so a hostile file can only make
 * the reader throw a `DicomError`. No DICOM library, nothing of Orthanc.
 */

export class DicomError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'DicomError';
	}
}

const IMPLICIT_VR_LE = '1.2.840.10008.1.2';
const EXPLICIT_VR_LE = '1.2.840.10008.1.2.1';
const MAX_DEPTH = 16;
const LONG_VRS = new Set([
	'OB',
	'OD',
	'OF',
	'OL',
	'OV',
	'OW',
	'SQ',
	'SV',
	'UC',
	'UN',
	'UR',
	'UT',
	'UV',
]);

/** One top-level element: where it starts, where its value starts and ends. */
export interface Element {
	readonly group: number;
	readonly element: number;
	/** The VR when the dataset is explicit, else null. */
	readonly vr: string | null;
	readonly headerStart: number;
	readonly valueStart: number;
	/** The offset after the element, a sequence's delimiter included. */
	readonly end: number;
	/** True when the length was undefined (a sequence or pixel data of items). */
	readonly undefinedLength: boolean;
}

export interface FileMeta {
	readonly transferSyntax: string;
	readonly implicit: boolean;
	/** Where the dataset starts. */
	readonly datasetStart: number;
}

function u16(bytes: Uint8Array, at: number): number {
	if (at + 2 > bytes.length) throw new DicomError('truncated');
	return (bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8);
}

function u32(bytes: Uint8Array, at: number): number {
	if (at + 4 > bytes.length) throw new DicomError('truncated');
	return (
		((bytes[at] ?? 0) |
			((bytes[at + 1] ?? 0) << 8) |
			((bytes[at + 2] ?? 0) << 16) |
			((bytes[at + 3] ?? 0) << 24)) >>>
		0
	);
}

export const ascii = (bytes: Uint8Array, start: number, end: number) =>
	String.fromCharCode(...bytes.subarray(start, end));

interface Header {
	readonly group: number;
	readonly element: number;
	readonly vr: string | null;
	readonly valueStart: number;
	/** Null when undefined (0xFFFFFFFF). */
	readonly length: number | null;
}

function readHeader(bytes: Uint8Array, pos: number, implicit: boolean): Header {
	const group = u16(bytes, pos);
	const element = u16(bytes, pos + 2);
	// Items and delimiters carry no VR, whatever the syntax.
	if (implicit || group === 0xfffe) {
		const length = u32(bytes, pos + 4);
		return {
			group,
			element,
			vr: null,
			valueStart: pos + 8,
			length: length === 0xffffffff ? null : length,
		};
	}
	if (pos + 8 > bytes.length) throw new DicomError('truncated');
	const vr = ascii(bytes, pos + 4, pos + 6);
	if (!/^[A-Z]{2}$/.test(vr)) throw new DicomError('bad VR');
	if (LONG_VRS.has(vr)) {
		const length = u32(bytes, pos + 8);
		return {
			group,
			element,
			vr,
			valueStart: pos + 12,
			length: length === 0xffffffff ? null : length,
		};
	}
	return {
		group,
		element,
		vr,
		valueStart: pos + 8,
		length: u16(bytes, pos + 6),
	};
}

/** The offset after an element's value; follows undefined-length sequences. */
function skipValue(
	bytes: Uint8Array,
	header: Header,
	implicit: boolean,
	depth: number,
): number {
	if (header.length !== null) {
		const end = header.valueStart + header.length;
		if (end > bytes.length) throw new DicomError('truncated');
		return end;
	}
	// An `UN` of undefined length holds an implicit-VR sequence.
	return skipItems(
		bytes,
		header.valueStart,
		implicit || header.vr === 'UN',
		depth + 1,
	);
}

/** Items up to the sequence delimiter; returns the offset after it. */
function skipItems(
	bytes: Uint8Array,
	start: number,
	implicit: boolean,
	depth: number,
): number {
	if (depth > MAX_DEPTH) throw new DicomError('too deep');
	let pos = start;
	for (;;) {
		const header = readHeader(bytes, pos, implicit);
		if (header.group !== 0xfffe) throw new DicomError('bad item');
		if (header.element === 0xe0dd) return header.valueStart;
		if (header.element !== 0xe000) throw new DicomError('bad item');
		if (header.length !== null) {
			pos = header.valueStart + header.length;
			if (pos > bytes.length) throw new DicomError('truncated');
		} else {
			pos = skipItemContent(bytes, header.valueStart, implicit, depth + 1);
		}
	}
}

/** The elements of an undefined-length item up to its delimiter. */
function skipItemContent(
	bytes: Uint8Array,
	start: number,
	implicit: boolean,
	depth: number,
): number {
	if (depth > MAX_DEPTH) throw new DicomError('too deep');
	let pos = start;
	for (;;) {
		const header = readHeader(bytes, pos, implicit);
		if (header.group === 0xfffe) {
			if (header.element === 0xe00d) return header.valueStart;
			throw new DicomError('bad item');
		}
		pos = skipValue(bytes, header, implicit, depth);
	}
}

/**
 * The file meta information: the transfer syntax and the media storage class.
 * The group 0002 is always explicit VR little endian.
 */
export function readFileMeta(bytes: Uint8Array): {
	meta: FileMeta;
	mediaStorageClass: string | null;
} {
	if (bytes.length < 132 || ascii(bytes, 128, 132) !== 'DICM')
		throw new DicomError('no DICM prefix');
	let pos = 132;
	let transferSyntax: string | null = null;
	let mediaStorageClass: string | null = null;
	while (pos + 8 <= bytes.length && u16(bytes, pos) === 0x0002) {
		const header = readHeader(bytes, pos, false);
		if (header.length === null) throw new DicomError('bad meta');
		const end = header.valueStart + header.length;
		if (end > bytes.length) throw new DicomError('truncated');
		const value = () =>
			ascii(bytes, header.valueStart, end).replace(/[\0 ]+$/, '');
		if (header.element === 0x0010) transferSyntax = value();
		if (header.element === 0x0002) mediaStorageClass = value();
		pos = end;
	}
	if (!transferSyntax) throw new DicomError('no transfer syntax');
	return {
		meta: {
			transferSyntax,
			implicit: transferSyntax === IMPLICIT_VR_LE,
			datasetStart: pos,
		},
		mediaStorageClass,
	};
}

/**
 * The top-level elements from `start`, in file order, until `stop` says so
 * (the stopping element is not returned) or the buffer ends. A truncated
 * element throws.
 */
export function readTopLevel(
	bytes: Uint8Array,
	start: number,
	implicit: boolean,
	stop: (group: number, element: number) => boolean,
): Element[] {
	const out: Element[] = [];
	let pos = start;
	while (pos + 8 <= bytes.length) {
		const header = readHeader(bytes, pos, implicit);
		if (header.group === 0xfffe) throw new DicomError('stray item');
		if (stop(header.group, header.element)) break;
		const end = skipValue(bytes, header, implicit, 0);
		out.push({
			group: header.group,
			element: header.element,
			vr: header.vr,
			headerStart: pos,
			valueStart: header.valueStart,
			end,
			undefinedLength: header.length === null,
		});
		pos = end;
	}
	return out;
}

export const isImplicit = (transferSyntax: string) =>
	transferSyntax === IMPLICIT_VR_LE;

/** A DICOM UID: dot-separated numeric components, at most 64 characters. */
export const UID = /^[0-9]+(\.[0-9]+)*$/;
export { EXPLICIT_VR_LE, IMPLICIT_VR_LE };
