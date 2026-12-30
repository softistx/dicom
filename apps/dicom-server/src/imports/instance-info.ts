import {
	ascii,
	DicomError,
	type Element,
	readFileMeta,
	readTopLevel,
	UID,
} from './dicom-read';

export type Skip =
	'not-dicom' | 'dicomdir' | 'unsupported-transfer-syntax' | 'no-study';

/** Big endian (retired), and datasets deflated as a whole: not read. */
const UNSUPPORTED_SYNTAXES = new Set([
	'1.2.840.10008.1.2.2',
	'1.2.840.10008.1.2.1.99',
]);
const MEDIA_DICOMDIR = '1.2.840.10008.1.3.10';

const isUid = (value: string | undefined): value is string =>
	value !== undefined && value.length <= 64 && UID.test(value);

export interface InstanceInfo {
	readonly studyInstanceUid: string;
	readonly seriesInstanceUid: string;
	readonly sopInstanceUid: string;
	readonly modality: string | null;
	readonly studyDate: string | null;
	readonly description: string | null;
	readonly patient: {
		readonly id: string | null;
		readonly name: string | null;
		readonly birthDate: string | null;
		readonly sex: string | null;
	};
}

const clean = (value: string | undefined) => {
	const trimmed = (value ?? '')
		.replace(/[\0 ]+$/, '')
		// biome-ignore lint/suspicious/noControlCharactersInRegex: the summary never carries control characters
		.replace(/[\u0000-\u001f\u007f]/g, '')
		.trim();
	return trimmed === '' ? null : trimmed.slice(0, 256);
};

function dicomDate(value: string | null): string | null {
	const match = /^(\d{4})(\d{2})(\d{2})$/.exec(value ?? '');
	return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

/** The text of the head's elements, decoded by the dataset's character set. */
function elementText(head: Uint8Array, elements: readonly Element[]) {
	const find = (group: number, element: number) =>
		elements.find((one) => one.group === group && one.element === element);
	const charset = clean(
		(() => {
			const one = find(0x0008, 0x0005);
			return one ? ascii(head, one.valueStart, one.end) : undefined;
		})(),
	);
	const decoder = new TextDecoder(
		charset?.toUpperCase().includes('192') ? 'utf-8' : 'latin1',
	);
	return (group: number, element: number) => {
		const one = find(group, element);
		if (!one || one.undefinedLength) return undefined;
		return decoder.decode(head.subarray(one.valueStart, one.end));
	};
}

/**
 * Names an instance from the head of its file (its first few MiB). Returns the
 * reason when the file is not an instance this import can take: no `DICM`
 * prefix, a DICOMDIR, an unsupported transfer syntax, or no study, series and
 * instance UIDs.
 */
export function readInstanceInfo(
	head: Uint8Array,
): { ok: true; info: InstanceInfo } | { ok: false; reason: Skip } {
	let parsed: ReturnType<typeof readFileMeta>;
	try {
		parsed = readFileMeta(head);
	} catch {
		return { ok: false, reason: 'not-dicom' };
	}
	const { meta, mediaStorageClass } = parsed;
	if (mediaStorageClass === MEDIA_DICOMDIR)
		return { ok: false, reason: 'dicomdir' };
	if (
		UNSUPPORTED_SYNTAXES.has(meta.transferSyntax) ||
		!(meta.implicit || meta.transferSyntax.startsWith('1.2.840.10008.1.2.'))
	)
		return { ok: false, reason: 'unsupported-transfer-syntax' };
	let elements: Element[] = [];
	try {
		// Every attribute read here sits before group 0028.
		elements = readTopLevel(
			head,
			meta.datasetStart,
			meta.implicit,
			(group) => group >= 0x0028,
		);
	} catch (error) {
		if (!(error instanceof DicomError)) throw error;
		// A head cut inside an element: what was read before is still usable.
	}
	const text = elementText(head, elements);
	const uid = (group: number, element: number) => {
		const value = text(group, element)?.replace(/[\0 ]+$/, '');
		return isUid(value) ? value : undefined;
	};
	const studyInstanceUid = uid(0x0020, 0x000d);
	const seriesInstanceUid = uid(0x0020, 0x000e);
	const sopInstanceUid = uid(0x0008, 0x0018);
	if (!studyInstanceUid || !seriesInstanceUid || !sopInstanceUid)
		return { ok: false, reason: 'no-study' };
	return {
		ok: true,
		info: {
			studyInstanceUid,
			seriesInstanceUid,
			sopInstanceUid,
			modality: clean(text(0x0008, 0x0060)),
			studyDate: dicomDate(clean(text(0x0008, 0x0020))),
			description: clean(text(0x0008, 0x1030)),
			patient: {
				id: clean(text(0x0010, 0x0020)),
				name: clean(text(0x0010, 0x0010)),
				birthDate: dicomDate(clean(text(0x0010, 0x0030))),
				sex: clean(text(0x0010, 0x0040)),
			},
		},
	};
}
