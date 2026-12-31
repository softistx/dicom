import type { Edit } from './dicom-edits';
import { DicomError, type Element } from './dicom-read';
import { concat, itemOf, sequenceHeader, textElement } from './dicom-write';

export const ORIGINAL_ATTRIBUTES = 0x04000561;
const MODIFYING_SYSTEM = 'softistx-dicom';
const SOURCE_OF_VALUES = 'CD or zip import';

function dicomDateTime(now: Date): string {
	const p = (n: number, width = 2) => String(n).padStart(width, '0');
	return `${p(now.getUTCFullYear(), 4)}${p(now.getUTCMonth() + 1)}${p(now.getUTCDate())}${p(now.getUTCHours())}${p(now.getUTCMinutes())}${p(now.getUTCSeconds())}`;
}

/**
 * The item of the Original Attributes Sequence that keeps `replaced`, the
 * elements about to change, verbatim in its Modified Attributes Sequence.
 */
function originalItem(
	bytes: Uint8Array,
	replaced: readonly (Element | undefined)[],
	now: Date,
	implicit: boolean,
): Uint8Array {
	const originals = concat(
		replaced.flatMap((one) =>
			one ? [bytes.subarray(one.headerStart, one.end)] : [],
		),
	);
	const modified = concat([
		sequenceHeader(0x04000550, 8 + originals.length, implicit),
		itemOf(originals),
	]);
	return itemOf(
		concat([
			modified,
			textElement(0x04000562, 'DT', dicomDateTime(now), implicit),
			textElement(0x04000563, 'LO', MODIFYING_SYSTEM, implicit),
			textElement(0x04000564, 'LO', SOURCE_OF_VALUES, implicit),
			textElement(0x04000565, 'CS', 'COERCE', implicit),
		]),
	);
}

interface OriginalAttributes {
	/** The elements about to change, in the order the item keeps them. */
	readonly replaced: readonly (Element | undefined)[];
	/** The sequence the dataset already holds. */
	readonly existing: Element | undefined;
	/** Where a new sequence goes. */
	readonly stopPos: number;
	readonly implicit: boolean;
	readonly now: Date;
}

/** The edits that add one item to the sequence, or start the sequence. */
export function originalAttributesEdits(
	bytes: Uint8Array,
	{ replaced, existing, stopPos, implicit, now }: OriginalAttributes,
): Edit[] {
	const item = originalItem(bytes, replaced, now, implicit);
	if (!existing)
		return [
			{
				start: stopPos,
				end: stopPos,
				bytes: concat([
					sequenceHeader(ORIGINAL_ATTRIBUTES, item.length, implicit),
					item,
				]),
				order: ORIGINAL_ATTRIBUTES,
			},
		];
	if (existing.vr !== null && existing.vr !== 'SQ')
		throw new DicomError('the original attributes are not a sequence');
	if (existing.undefinedLength)
		// Before the sequence delimitation item (8 bytes).
		return [
			{
				start: existing.end - 8,
				end: existing.end - 8,
				bytes: item,
				order: ORIGINAL_ATTRIBUTES,
			},
		];
	const oldLength = existing.end - existing.valueStart;
	return [
		{
			start: existing.headerStart,
			end: existing.valueStart,
			bytes: sequenceHeader(
				ORIGINAL_ATTRIBUTES,
				oldLength + item.length,
				implicit,
			),
			order: ORIGINAL_ATTRIBUTES,
		},
		{
			start: existing.end,
			end: existing.end,
			bytes: item,
			order: ORIGINAL_ATTRIBUTES + 1,
		},
	];
}
