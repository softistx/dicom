/**
 * A minimal DICOM Part 10 writer for Modality Worklist files: explicit VR
 * little endian, explicit lengths, the elements Orthanc's Worklists plugin
 * serves in a C-FIND answer. No DICOM library: the dataset is small and fixed,
 * and nothing of Orthanc is linked or copied.
 */

type Vr = 'AE' | 'CS' | 'DA' | 'LO' | 'PN' | 'SH' | 'TM' | 'UI';
type Tag = readonly [group: number, element: number];

export interface Element {
	readonly tag: Tag;
	readonly vr: Vr;
	readonly value: string;
}

export interface SequenceElement {
	readonly tag: Tag;
	readonly items: readonly (readonly (Element | SequenceElement)[])[];
}

const isSequence = (e: Element | SequenceElement): e is SequenceElement =>
	'items' in e;

const encoder = new TextEncoder();

function u16(n: number): number[] {
	return [n & 0xff, (n >> 8) & 0xff];
}

function u32(n: number): number[] {
	return [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
}

function header(tag: Tag, vr: string): number[] {
	return [...u16(tag[0]), ...u16(tag[1]), vr.charCodeAt(0), vr.charCodeAt(1)];
}

/** Values are padded to an even length: UI with a NUL, the others with a space. */
function encodeElement(element: Element): number[] {
	const bytes = [...encoder.encode(element.value)];
	if (bytes.length % 2 === 1) bytes.push(element.vr === 'UI' ? 0x00 : 0x20);
	return [...header(element.tag, element.vr), ...u16(bytes.length), ...bytes];
}

function encodeDataset(elements: readonly (Element | SequenceElement)[]) {
	const sorted = [...elements].sort(
		(a, b) => a.tag[0] - b.tag[0] || a.tag[1] - b.tag[1],
	);
	return sorted.flatMap((element) =>
		isSequence(element) ? encodeSequence(element) : encodeElement(element),
	);
}

function encodeSequence(sequence: SequenceElement): number[] {
	const items = sequence.items.flatMap((item) => {
		const body = encodeDataset(item);
		// Item (FFFE,E000), explicit length.
		return [...u16(0xfffe), ...u16(0xe000), ...u32(body.length), ...body];
	});
	return [...header(sequence.tag, 'SQ'), 0, 0, ...u32(items.length), ...items];
}

const WORKLIST_SOP_CLASS = '1.2.840.10008.5.1.4.31';
const EXPLICIT_VR_LITTLE_ENDIAN = '1.2.840.10008.1.2.1';

/** The file: 128-byte preamble, `DICM`, the file meta group, then the dataset. */
export function encodeWorklistFile(
	dataset: readonly (Element | SequenceElement)[],
	sopInstanceUid: string,
): Uint8Array {
	const meta = [
		...encodeElement({
			tag: [0x0002, 0x0002],
			vr: 'UI',
			value: WORKLIST_SOP_CLASS,
		}),
		...encodeElement({
			tag: [0x0002, 0x0003],
			vr: 'UI',
			value: sopInstanceUid,
		}),
		...encodeElement({
			tag: [0x0002, 0x0010],
			vr: 'UI',
			value: EXPLICIT_VR_LITTLE_ENDIAN,
		}),
	];
	// (0002,0001) File Meta Information Version, VR OB: two reserved bytes and a 4-byte length.
	const version = [...header([0x0002, 0x0001], 'OB'), 0, 0, ...u32(2), 0, 1];
	const groupLength = [
		...header([0x0002, 0x0000], 'UL'),
		...u16(4),
		...u32(version.length + meta.length),
	];
	return Uint8Array.from([
		...new Array<number>(128).fill(0),
		...encoder.encode('DICM'),
		...groupLength,
		...version,
		...meta,
		...encodeDataset(dataset),
	]);
}
