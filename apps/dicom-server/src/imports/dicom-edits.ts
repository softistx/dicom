import { DicomError } from './dicom-read';
import { concat } from './dicom-write';

export interface Edit {
	readonly start: number;
	readonly end: number;
	readonly bytes: Uint8Array;
	/** Orders two inserts at the same offset: ascending tag order. */
	readonly order: number;
}

/** The file with its edits made: everything between them is copied as it is. */
export function applyEdits(bytes: Uint8Array, edits: Edit[]): Uint8Array {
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
