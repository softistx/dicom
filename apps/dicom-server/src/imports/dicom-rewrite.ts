import { DicomError, readFileMeta, readTopLevel } from './dicom-read';

/**
 * Rewrites the patient identity of one instance at commit: PatientID
 * (0010,0020) and Issuer of Patient ID (0010,0021) take the consuming app's
 * values, and the values they replace are kept in an item of the Original
 * Attributes Sequence (0400,0561), as DICOM PS3.3 C.12.1.1.9 asks of a system
 * that coerces attributes. When `remap` is given (a study whose UID another
 * patient already holds in Orthanc) the Study, Series and SOP Instance UIDs, and
 * the SOP UID of the file meta, take new values and the old ones join the
 * original attributes too. Nothing else of the dataset changes: the bytes before
 * the first edit, between edits and after the last (the pixel data included) are
 * copied as they are.
 */

export interface PatientIdentity {
	readonly id: string;
	/** Null or empty: the instance carries no issuer afterwards. */
	readonly issuer: string | null;
}

/** Printable ASCII without the backslash (the value separator), 1 to 64 characters. */
export const PATIENT_TEXT = /^[\u0020-\u005b\u005d-\u007e]{1,64}$/;

const MODIFYING_SYSTEM = 'softistx-dicom';
const SOURCE_OF_VALUES = 'CD or zip import';
const ORIGINAL_ATTRIBUTES = 0x04000561;
const PATIENT_ID = 0x00100020;
const ISSUER = 0x00100021;
const SOP_INSTANCE_UID = 0x00080018;
const STUDY_INSTANCE_UID = 0x0020000d;
const SERIES_INSTANCE_UID = 0x0020000e;
const META_GROUP_LENGTH = 0x00020000;
const META_SOP_INSTANCE_UID = 0x00020003;

const tagOf = (group: number, element: number) =>
	((group << 16) | element) >>> 0;

const encoder = new TextEncoder();

function u16(n: number): number[] {
	return [n & 0xff, (n >> 8) & 0xff];
}
function u32(n: number): number[] {
	return [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
}
const tagBytes = (tag: number) => [...u16(tag >>> 16), ...u16(tag & 0xffff)];

/** Pads to an even length: a space, or a NUL for a UID. */
function pad(value: string, filler = 0x20): Uint8Array {
	const bytes = encoder.encode(value);
	if (bytes.length % 2 === 0) return bytes;
	const padded = new Uint8Array(bytes.length + 1);
	padded.set(bytes);
	padded[bytes.length] = filler;
	return padded;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.length;
	}
	return out;
}

/** A text element (`LO`, `CS`, `DT`) in the dataset's own syntax. */
function textElement(
	tag: number,
	vr: string,
	value: string,
	implicit: boolean,
): Uint8Array {
	const body = pad(value, vr === 'UI' ? 0 : 0x20);
	return implicit
		? concat([Uint8Array.from([...tagBytes(tag), ...u32(body.length)]), body])
		: concat([
				Uint8Array.from([
					...tagBytes(tag),
					vr.charCodeAt(0),
					vr.charCodeAt(1),
					...u16(body.length),
				]),
				body,
			]);
}

const itemOf = (content: Uint8Array): Uint8Array =>
	concat([
		Uint8Array.from([...u16(0xfffe), ...u16(0xe000), ...u32(content.length)]),
		content,
	]);

/** The header of an `SQ` of a given value length. */
function sequenceHeader(
	tag: number,
	length: number,
	implicit: boolean,
): Uint8Array {
	return implicit
		? Uint8Array.from([...tagBytes(tag), ...u32(length)])
		: Uint8Array.from([...tagBytes(tag), 0x53, 0x51, 0, 0, ...u32(length)]);
}

function dicomDateTime(now: Date): string {
	const p = (n: number, width = 2) => String(n).padStart(width, '0');
	return `${p(now.getUTCFullYear(), 4)}${p(now.getUTCMonth() + 1)}${p(now.getUTCDate())}${p(now.getUTCHours())}${p(now.getUTCMinutes())}${p(now.getUTCSeconds())}`;
}

/** The new UIDs of one instance when its study is remapped (docs/import.md). */
export interface UidRemap {
	readonly study: string;
	readonly series: string;
	readonly sop: string;
}

interface Edit {
	readonly start: number;
	readonly end: number;
	readonly bytes: Uint8Array;
	/** Orders two inserts at the same offset: ascending tag order. */
	readonly order: number;
}

const LONG_FORM = new Set([
	'OB',
	'OD',
	'OF',
	'OL',
	'OW',
	'SQ',
	'UC',
	'UN',
	'UR',
	'UT',
]);

/**
 * The edits that give an instance a new SOP Instance UID in its file meta
 * (0002,0003) and keep the group length (0002,0000) true. The file meta is
 * always explicit VR little endian.
 */
function metaSopEdits(bytes: Uint8Array, sop: string): Edit[] {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const edits: Edit[] = [];
	let pos = 132;
	let lengthAt: number | undefined;
	let delta = 0;
	while (pos + 8 <= bytes.length && view.getUint16(pos, true) === 0x0002) {
		const tag = tagOf(view.getUint16(pos, true), view.getUint16(pos + 2, true));
		const vr = String.fromCharCode(bytes[pos + 4] ?? 0, bytes[pos + 5] ?? 0);
		const long = LONG_FORM.has(vr);
		const length = long
			? view.getUint32(pos + 8, true)
			: view.getUint16(pos + 6, true);
		const end = pos + (long ? 12 : 8) + length;
		if (end > bytes.length) throw new DicomError('truncated');
		if (tag === META_GROUP_LENGTH) lengthAt = pos + 8;
		if (tag === META_SOP_INSTANCE_UID) {
			const element = textElement(tag, 'UI', sop, false);
			delta = element.length - (end - pos);
			edits.push({ start: pos, end, bytes: element, order: tag });
		}
		pos = end;
	}
	if (edits.length === 0) throw new DicomError('no media storage instance uid');
	if (lengthAt !== undefined && delta !== 0) {
		const groupLength = view.getUint32(lengthAt, true) + delta;
		edits.push({
			start: lengthAt,
			end: lengthAt + 4,
			bytes: Uint8Array.from(u32(groupLength)),
			order: META_GROUP_LENGTH,
		});
	}
	return edits;
}

export function rewritePatient(
	bytes: Uint8Array,
	patient: PatientIdentity,
	now: Date,
	remap?: UidRemap,
): Uint8Array {
	if (!PATIENT_TEXT.test(patient.id))
		throw new DicomError('the patient id is not valid');
	const issuer = patient.issuer ?? '';
	if (issuer !== '' && !PATIENT_TEXT.test(issuer))
		throw new DicomError('the issuer is not valid');
	const { meta } = readFileMeta(bytes);
	const { implicit } = meta;
	const elements = readTopLevel(
		bytes,
		meta.datasetStart,
		implicit,
		(group, element) => tagOf(group, element) > ORIGINAL_ATTRIBUTES,
	);
	const at = (tag: number) =>
		elements.find((one) => tagOf(one.group, one.element) === tag);
	const stopPos = elements.at(-1)?.end ?? meta.datasetStart;
	const firstAfter = (tag: number) =>
		elements.find((one) => tagOf(one.group, one.element) > tag)?.headerStart ??
		stopPos;

	const sopElement = remap ? at(SOP_INSTANCE_UID) : undefined;
	const studyElement = remap ? at(STUDY_INSTANCE_UID) : undefined;
	const seriesElement = remap ? at(SERIES_INSTANCE_UID) : undefined;
	const pid = at(PATIENT_ID);
	const old = at(ISSUER);
	const existing = at(ORIGINAL_ATTRIBUTES);
	const edits: Edit[] = [];

	if (remap) {
		if (!sopElement || !studyElement || !seriesElement)
			throw new DicomError('the instance has no study, series or SOP UID');
		for (const [one, tag, value] of [
			[sopElement, SOP_INSTANCE_UID, remap.sop],
			[studyElement, STUDY_INSTANCE_UID, remap.study],
			[seriesElement, SERIES_INSTANCE_UID, remap.series],
		] as const)
			edits.push({
				start: one.headerStart,
				end: one.end,
				bytes: textElement(tag, 'UI', value, implicit),
				order: tag,
			});
		edits.push(...metaSopEdits(bytes, remap.sop));
	}
	edits.push({
		start: pid?.headerStart ?? firstAfter(PATIENT_ID),
		end: pid?.end ?? firstAfter(PATIENT_ID),
		bytes: textElement(PATIENT_ID, 'LO', patient.id, implicit),
		order: PATIENT_ID,
	});
	if (old || issuer !== '') {
		edits.push({
			start: old?.headerStart ?? firstAfter(ISSUER),
			end: old?.end ?? firstAfter(ISSUER),
			bytes: textElement(ISSUER, 'LO', issuer, implicit),
			order: ISSUER,
		});
	}

	// The values replaced, verbatim, in the item's Modified Attributes Sequence.
	const originals = concat(
		[sopElement, pid, old, studyElement, seriesElement].flatMap((one) =>
			one ? [bytes.subarray(one.headerStart, one.end)] : [],
		),
	);
	const modified = concat([
		sequenceHeader(0x04000550, 8 + originals.length, implicit),
		itemOf(originals),
	]);
	const item = itemOf(
		concat([
			modified,
			textElement(0x04000562, 'DT', dicomDateTime(now), implicit),
			textElement(0x04000563, 'LO', MODIFYING_SYSTEM, implicit),
			textElement(0x04000564, 'LO', SOURCE_OF_VALUES, implicit),
			textElement(0x04000565, 'CS', 'COERCE', implicit),
		]),
	);

	if (!existing) {
		edits.push({
			start: stopPos,
			end: stopPos,
			bytes: concat([
				sequenceHeader(ORIGINAL_ATTRIBUTES, item.length, implicit),
				item,
			]),
			order: ORIGINAL_ATTRIBUTES,
		});
	} else if (existing.vr !== null && existing.vr !== 'SQ') {
		throw new DicomError('the original attributes are not a sequence');
	} else if (existing.undefinedLength) {
		// Before the sequence delimitation item (8 bytes).
		edits.push({
			start: existing.end - 8,
			end: existing.end - 8,
			bytes: item,
			order: ORIGINAL_ATTRIBUTES,
		});
	} else {
		const oldLength = existing.end - existing.valueStart;
		edits.push({
			start: existing.headerStart,
			end: existing.valueStart,
			bytes: sequenceHeader(
				ORIGINAL_ATTRIBUTES,
				oldLength + item.length,
				implicit,
			),
			order: ORIGINAL_ATTRIBUTES,
		});
		edits.push({
			start: existing.end,
			end: existing.end,
			bytes: item,
			order: ORIGINAL_ATTRIBUTES + 1,
		});
	}

	edits.sort((a, b) => a.start - b.start || a.order - b.order);
	const parts: Uint8Array[] = [];
	let cursor = 0;
	for (const edit of edits) {
		if (edit.start < cursor) throw new DicomError('overlapping edits');
		parts.push(bytes.subarray(cursor, edit.start), edit.bytes);
		cursor = edit.end;
	}
	parts.push(bytes.subarray(cursor));
	return concat(parts);
}
