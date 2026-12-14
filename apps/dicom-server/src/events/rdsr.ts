// biome-ignore-all lint/style/useNamingConvention: Orthanc's tag JSON names its fields in PascalCase
import type { DoseIrradiationEvent } from '../../../../packages/dicom/src/dose';

/**
 * Reads a Radiation Dose Structured Report (X-Ray Radiation Dose SR, SOP class
 * 1.2.840.10008.5.1.4.1.1.88.67) from Orthanc's simplified tag JSON
 * (`GET /instances/{id}/tags?simplify`), and returns the values the dose event
 * carries, in fixed units. Pure: no I/O, so the specs feed it synthetic trees.
 *
 * Concept codes are DCM (DICOM PS3.16, CID 10001 to 10013, TID 10001, 10002,
 * 10003, 10011, 10012). Values that are absent, or in a unit that cannot be
 * converted, are null: a wrong number is worse than none.
 */

export const RDSR_SOP_CLASS_UID = '1.2.840.10008.5.1.4.1.1.88.67';

const CODE = {
	doseReport: '113701',
	ctAccumulated: '113811',
	ctTotalDlp: '113813',
	ctAcquisition: '113819',
	ctAcquisitionType: '113820',
	meanCtdiVol: '113830',
	dlp: '113838',
	irradiationEventUid: '113769',
	accumulatedProjection: '113702',
	dapTotal: '113722',
	fluoroDapTotal: '113726',
	acquisitionDapTotal: '113727',
	fluoroTimeTotal: '113730',
	irradiationEventXRay: '113706',
	eventDap: '113724',
	eventType: '113721',
	deviceSerial: '121016',
} as const;

/** One node of Orthanc's simplified tag JSON: only the names this reader uses. */
export interface Item {
	readonly SOPInstanceUID?: unknown;
	readonly SOPClassUID?: unknown;
	readonly ValueType?: unknown;
	readonly ConceptNameCodeSequence?: unknown;
	readonly ConceptCodeSequence?: unknown;
	readonly ContentSequence?: unknown;
	readonly MeasuredValueSequence?: unknown;
	readonly MeasurementUnitsCodeSequence?: unknown;
	readonly NumericValue?: unknown;
	readonly TextValue?: unknown;
	readonly UID?: unknown;
	readonly CodeValue?: unknown;
	readonly CodeMeaning?: unknown;
	readonly ContentDate?: unknown;
	readonly ContentTime?: unknown;
	readonly DeviceSerialNumber?: unknown;
}

const asItems = (value: unknown): readonly Item[] =>
	Array.isArray(value)
		? value.filter(
				(item): item is Item => typeof item === 'object' && item !== null,
			)
		: [];

const str = (value: unknown): string | null =>
	typeof value === 'string' && value.trim() ? value.trim() : null;

const conceptOf = (item: Item): string | null =>
	str(asItems(item.ConceptNameCodeSequence)[0]?.CodeValue);

/** All the descendants of `items`, depth first, with the concept path above them. */
function* walk(items: readonly Item[]): Generator<Item> {
	for (const item of items) {
		yield item;
		yield* walk(asItems(item.ContentSequence));
	}
}

function findContainers(items: readonly Item[], code: string): readonly Item[] {
	return [...walk(items)].filter(
		(item) => item.ValueType === 'CONTAINER' && conceptOf(item) === code,
	);
}

/** `Gy.m2` and the like to the target unit, by factor; null for an unknown unit. */
const FACTORS = {
	ctdi: { mGy: 1, Gy: 1000, cGy: 10, uGy: 0.001 },
	dlp: { 'mGy.cm': 1, 'Gy.cm': 1000, 'cGy.cm': 10, 'uGy.cm': 0.001 },
	dap: {
		'Gy.cm2': 1,
		'Gy.m2': 10_000,
		'mGy.cm2': 0.001,
		'cGy.cm2': 0.01,
		'dGy.cm2': 0.1,
		'uGy.m2': 0.01,
		'mGy.m2': 10,
		'cGy.m2': 100,
		'dGy.m2': 1000,
	},
	seconds: { s: 1, min: 60, ms: 0.001 },
} as const satisfies Record<string, Record<string, number>>;

type Quantity = keyof typeof FACTORS;

const normalizeUnit = (unit: string) =>
	unit
		.replace(/µ/g, 'u')
		.replace(/\s+/g, '')
		.replace(/·|\*/g, '.')
		.replace(/\^2|²/g, '2');

/** The first NUM child with this concept, converted to the quantity's unit. */
function numeric(
	items: readonly Item[],
	code: string,
	quantity: Quantity,
): number | null {
	for (const item of items) {
		if (item.ValueType !== 'NUM' || conceptOf(item) !== code) continue;
		const measured = asItems(item.MeasuredValueSequence)[0];
		if (!measured) continue;
		const raw = str(measured.NumericValue);
		if (raw === null) continue;
		const value = Number(raw);
		const unit = str(
			asItems(measured.MeasurementUnitsCodeSequence)[0]?.CodeValue,
		);
		if (!Number.isFinite(value) || value < 0 || unit === null) continue;
		const table: Record<string, number> = FACTORS[quantity];
		const factor = table[normalizeUnit(unit)];
		if (factor === undefined) continue;
		return round(value * factor);
	}
	return null;
}

const round = (value: number) => Number(value.toPrecision(10));

function meaningOf(items: readonly Item[], code: string): string | null {
	for (const item of items) {
		if (conceptOf(item) !== code) continue;
		const concept = asItems(item.ConceptCodeSequence)[0];
		const meaning = str(concept?.CodeMeaning);
		if (meaning) return meaning;
	}
	return null;
}

function uidOf(items: readonly Item[]): string | null {
	for (const item of items) {
		if (conceptOf(item) === CODE.irradiationEventUid) return str(item.UID);
	}
	return null;
}

const sum = (values: readonly (number | null)[]): number | null => {
	const present = values.filter((value): value is number => value !== null);
	return present.length === 0
		? null
		: round(present.reduce((a, b) => a + b, 0));
};

export interface RdsrValues {
	readonly modality: 'CT' | null;
	readonly ctdiVolMaxMGy: number | null;
	readonly dlpTotalMGyCm: number | null;
	readonly dapTotalGyCm2: number | null;
	readonly fluoroscopyTimeSeconds: number | null;
	readonly irradiationEvents: readonly DoseIrradiationEvent[];
	readonly deviceSerial: string | null;
	/** ISO 8601 (UTC) of ContentDate and ContentTime, or null. */
	readonly reportedAt: string | null;
}

/** True when the tag JSON is an X-Ray Radiation Dose SR. */
export const isRdsr = (tags: Item): boolean =>
	str(tags.SOPClassUID) === RDSR_SOP_CLASS_UID;

export function parseRdsr(tags: Item): RdsrValues {
	const content = asItems(tags.ContentSequence);

	const ctEvents: DoseIrradiationEvent[] = findContainers(
		content,
		CODE.ctAcquisition,
	).map((container) => {
		const children = asItems(container.ContentSequence);
		return {
			uid: uidOf(children),
			acquisitionType: meaningOf(children, CODE.ctAcquisitionType),
			ctdiVolMGy: numeric(children, CODE.meanCtdiVol, 'ctdi'),
			dlpMGyCm: numeric(children, CODE.dlp, 'dlp'),
			dapGyCm2: null,
		};
	});
	const projectionEvents: DoseIrradiationEvent[] = findContainers(
		content,
		CODE.irradiationEventXRay,
	).map((container) => {
		const children = asItems(container.ContentSequence);
		return {
			uid: uidOf(children),
			acquisitionType: meaningOf(children, CODE.eventType),
			ctdiVolMGy: null,
			dlpMGyCm: null,
			dapGyCm2: numeric(children, CODE.eventDap, 'dap'),
		};
	});
	const irradiationEvents = [...ctEvents, ...projectionEvents];

	const ctAccumulated = asItems(
		findContainers(content, CODE.ctAccumulated)[0]?.ContentSequence,
	);
	const projection = asItems(
		findContainers(content, CODE.accumulatedProjection)[0]?.ContentSequence,
	);

	const ctdiValues = ctEvents
		.map((event) => event.ctdiVolMGy)
		.filter((value): value is number => value !== null);
	// A half total (only fluoroscopy or only acquisition) would understate: both or the events.
	const fluoroDap = numeric(projection, CODE.fluoroDapTotal, 'dap');
	const acquisitionDap = numeric(projection, CODE.acquisitionDapTotal, 'dap');
	const dapTotal =
		numeric(projection, CODE.dapTotal, 'dap') ??
		(fluoroDap !== null && acquisitionDap !== null
			? round(fluoroDap + acquisitionDap)
			: null) ??
		sum(projectionEvents.map((event) => event.dapGyCm2));

	return {
		modality: ctEvents.length > 0 ? 'CT' : null,
		ctdiVolMaxMGy: ctdiValues.length > 0 ? Math.max(...ctdiValues) : null,
		dlpTotalMGyCm:
			numeric(ctAccumulated, CODE.ctTotalDlp, 'dlp') ??
			sum(ctEvents.map((event) => event.dlpMGyCm)),
		dapTotalGyCm2: dapTotal,
		fluoroscopyTimeSeconds: numeric(
			projection,
			CODE.fluoroTimeTotal,
			'seconds',
		),
		irradiationEvents,
		deviceSerial: deviceSerial(content) ?? str(tags.DeviceSerialNumber),
		reportedAt: contentInstant(str(tags.ContentDate), str(tags.ContentTime)),
	};
}

/** The Device Observer Serial Number of the observer context (TID 1002). */
function deviceSerial(content: readonly Item[]): string | null {
	for (const item of walk(content)) {
		if (item.ValueType === 'TEXT' && conceptOf(item) === CODE.deviceSerial) {
			const value = str(item.TextValue);
			if (value) return value;
		}
	}
	return null;
}

/** `20261214` and `153005.123` to an ISO instant, read as UTC (the SR carries no offset); null when unusable. */
function contentInstant(
	date: string | null,
	time: string | null,
): string | null {
	const d = /^(\d{4})(\d{2})(\d{2})$/.exec(date ?? '');
	if (!d) return null;
	const t = /^(\d{2})(\d{2})(\d{2})?/.exec(time ?? '');
	const iso = `${d[1]}-${d[2]}-${d[3]}T${t?.[1] ?? '00'}:${t?.[2] ?? '00'}:${t?.[3] ?? '00'}.000Z`;
	const parsed = new Date(iso);
	return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}
