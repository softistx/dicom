import { applyEdits, type Edit } from './dicom-edits';
import {
	DicomError,
	type Element,
	readFileMeta,
	readTopLevel,
} from './dicom-read';
import { tagOf, textElement } from './dicom-write';
import { metaSopEdits } from './file-meta-edits';
import {
	ORIGINAL_ATTRIBUTES,
	originalAttributesEdits,
} from './original-attributes';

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

/** The new UIDs of one instance when its study is remapped (docs/import.md). */
export interface UidRemap {
	readonly study: string;
	readonly series: string;
	readonly sop: string;
}

const PATIENT_ID = 0x00100020;
const ISSUER = 0x00100021;
const SOP_INSTANCE_UID = 0x00080018;
const STUDY_INSTANCE_UID = 0x0020000d;
const SERIES_INSTANCE_UID = 0x0020000e;

/** Each new UID over its element, then over the file meta. */
function uidEdits(
	bytes: Uint8Array,
	remap: UidRemap,
	implicit: boolean,
	[sopElement, studyElement, seriesElement]: readonly (Element | undefined)[],
): Edit[] {
	if (!sopElement || !studyElement || !seriesElement)
		throw new DicomError('the instance has no study, series or SOP UID');
	const edits: Edit[] = [];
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
	const edits: Edit[] = remap
		? uidEdits(bytes, remap, implicit, [
				sopElement,
				studyElement,
				seriesElement,
			])
		: [];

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

	edits.push(
		// The values replaced, verbatim, in the item's Modified Attributes Sequence.
		...originalAttributesEdits(bytes, {
			replaced: [sopElement, pid, old, studyElement, seriesElement],
			existing: at(ORIGINAL_ATTRIBUTES),
			stopPos,
			implicit,
			now,
		}),
	);
	return applyEdits(bytes, edits);
}
