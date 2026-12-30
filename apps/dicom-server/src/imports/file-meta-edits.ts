import type { Edit } from './dicom-edits';
import { DicomError } from './dicom-read';
import { tagOf, textElement, u32 } from './dicom-write';

const META_GROUP_LENGTH = 0x00020000;
const META_SOP_INSTANCE_UID = 0x00020003;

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
export function metaSopEdits(bytes: Uint8Array, sop: string): Edit[] {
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
