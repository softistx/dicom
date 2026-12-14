// biome-ignore-all lint/style/useNamingConvention: Orthanc's tag JSON names its fields in PascalCase
/**
 * Synthetic Radiation Dose SR content for the specs (never real patient data):
 * a small tree of content items, rendered either as Orthanc's simplified tag
 * JSON (`toTags`, for the unit specs) or as a `dump2dcm` text (`toDump`, for the
 * compose e2e). Test support only; nothing in the server imports it.
 */

export type Content =
	| {
			readonly kind: 'container';
			readonly code: string;
			readonly meaning: string;
			readonly children: readonly Content[];
	  }
	| {
			readonly kind: 'num';
			readonly code: string;
			readonly meaning: string;
			readonly value: string;
			readonly unit: string;
	  }
	| {
			readonly kind: 'code';
			readonly code: string;
			readonly meaning: string;
			readonly valueMeaning: string;
	  }
	| {
			readonly kind: 'uidref';
			readonly code: string;
			readonly meaning: string;
			readonly uid: string;
	  }
	| {
			readonly kind: 'text';
			readonly code: string;
			readonly meaning: string;
			readonly text: string;
	  };

export const container = (
	code: string,
	meaning: string,
	...children: Content[]
): Content => ({ kind: 'container', code, meaning, children });
export const num = (
	code: string,
	meaning: string,
	value: string,
	unit: string,
): Content => ({ kind: 'num', code, meaning, value, unit });
export const codeItem = (
	code: string,
	meaning: string,
	valueMeaning: string,
): Content => ({ kind: 'code', code, meaning, valueMeaning });
export const uidref = (
	code: string,
	meaning: string,
	uid: string,
): Content => ({
	kind: 'uidref',
	code,
	meaning,
	uid,
});
export const text = (
	code: string,
	meaning: string,
	value: string,
): Content => ({
	kind: 'text',
	code,
	meaning,
	text: value,
});

export interface Report {
	readonly sopInstanceUid: string;
	readonly studyInstanceUid: string;
	readonly seriesInstanceUid: string;
	readonly contentDate: string;
	readonly contentTime: string;
	readonly content: readonly Content[];
}

export const RDSR_SOP_CLASS = '1.2.840.10008.5.1.4.1.1.88.67';

const concept = (code: string, meaning: string) => [
	{ CodeValue: code, CodingSchemeDesignator: 'DCM', CodeMeaning: meaning },
];

function itemTags(item: Content): Record<string, unknown> {
	const base = {
		RelationshipType: 'CONTAINS',
		ConceptNameCodeSequence: concept(item.code, item.meaning),
	};
	switch (item.kind) {
		case 'container':
			return {
				...base,
				ValueType: 'CONTAINER',
				ContinuityOfContent: 'SEPARATE',
				ContentSequence: item.children.map(itemTags),
			};
		case 'num':
			return {
				...base,
				ValueType: 'NUM',
				MeasuredValueSequence: [
					{
						NumericValue: item.value,
						MeasurementUnitsCodeSequence: [
							{
								CodeValue: item.unit,
								CodingSchemeDesignator: 'UCUM',
								CodeMeaning: item.unit,
							},
						],
					},
				],
			};
		case 'code':
			return {
				...base,
				ValueType: 'CODE',
				ConceptCodeSequence: concept('000000', item.valueMeaning),
			};
		case 'uidref':
			return { ...base, ValueType: 'UIDREF', UID: item.uid };
		case 'text':
			return { ...base, ValueType: 'TEXT', TextValue: item.text };
	}
}

/** Orthanc's `GET /instances/{id}/tags?simplify` for the report. */
export function toTags(report: Report): Record<string, unknown> {
	return {
		SOPClassUID: RDSR_SOP_CLASS,
		SOPInstanceUID: report.sopInstanceUid,
		StudyInstanceUID: report.studyInstanceUid,
		SeriesInstanceUID: report.seriesInstanceUid,
		Modality: 'SR',
		ContentDate: report.contentDate,
		ContentTime: report.contentTime,
		ValueType: 'CONTAINER',
		ConceptNameCodeSequence: concept('113701', 'X-Ray Radiation Dose Report'),
		ContentSequence: report.content.map(itemTags),
	};
}

const TAG = {
	contentSequence: '(0040,a730)',
	conceptName: '(0040,a043)',
	conceptCode: '(0040,a168)',
	measured: '(0040,a300)',
	units: '(0040,08ea)',
} as const;

const line = (depth: number, text: string) => `${' '.repeat(depth)}${text}`;

function seq(depth: number, tag: string, items: string[][]): string[] {
	return [
		line(depth, `${tag} SQ (Sequence with explicit length #=${items.length})`),
		...items.flatMap((body) => [
			line(depth, '(fffe,e000) na (Item with explicit length)'),
			...body,
			line(depth, '(fffe,e00d) na (ItemDelimitationItem for re-encod.)'),
		]),
		line(depth, '(fffe,e0dd) na (SequenceDelimitationItem for re-encod.)'),
	];
}

const codeLines = (
	depth: number,
	code: string,
	meaning: string,
	scheme = 'DCM',
) => [
	line(depth, `(0008,0100) SH [${code}]`),
	line(depth, `(0008,0102) SH [${scheme}]`),
	line(depth, `(0008,0104) LO [${meaning}]`),
];

function itemDump(depth: number, item: Content): string[] {
	const out = [
		line(depth, '(0040,a010) CS [CONTAINS]'),
		...seq(depth, TAG.conceptName, [
			codeLines(depth + 1, item.code, item.meaning),
		]),
	];
	switch (item.kind) {
		case 'container':
			out.push(
				line(depth, '(0040,a040) CS [CONTAINER]'),
				line(depth, '(0040,a050) CS [SEPARATE]'),
				...seq(
					depth,
					TAG.contentSequence,
					item.children.map((child) => itemDump(depth + 1, child)),
				),
			);
			break;
		case 'num':
			out.push(
				line(depth, '(0040,a040) CS [NUM]'),
				...seq(depth, TAG.measured, [
					[
						line(depth + 1, `(0040,a30a) DS [${item.value}]`),
						...seq(depth + 1, TAG.units, [
							codeLines(depth + 2, item.unit, item.unit, 'UCUM'),
						]),
					],
				]),
			);
			break;
		case 'code':
			out.push(
				line(depth, '(0040,a040) CS [CODE]'),
				...seq(depth, TAG.conceptCode, [
					codeLines(depth + 1, '000000', item.valueMeaning),
				]),
			);
			break;
		case 'uidref':
			out.push(
				line(depth, '(0040,a040) CS [UIDREF]'),
				line(depth, `(0040,a124) UI [${item.uid}]`),
			);
			break;
		case 'text':
			out.push(
				line(depth, '(0040,a040) CS [TEXT]'),
				line(depth, `(0040,a160) UT [${item.text}]`),
			);
			break;
	}
	return out;
}

/** A `dump2dcm` text of the report, as an X-Ray Radiation Dose SR instance. */
export function toDump(
	report: Report,
	patient: { id: string; accession: string },
) {
	return [
		'# Synthetic RDSR for the e2e spec: no real patient.',
		`(0008,0016) UI [${RDSR_SOP_CLASS}]`,
		`(0008,0018) UI [${report.sopInstanceUid}]`,
		`(0008,0020) DA [${report.contentDate}]`,
		`(0008,0023) DA [${report.contentDate}]`,
		`(0008,0030) TM [${report.contentTime}]`,
		`(0008,0033) TM [${report.contentTime}]`,
		`(0008,0050) SH [${patient.accession}]`,
		'(0008,0060) CS [SR]',
		'(0010,0010) PN [Test^Synthetic]',
		`(0010,0020) LO [${patient.id}]`,
		'(0010,0030) DA [19700101]',
		'(0010,0040) CS [O]',
		`(0020,000d) UI [${report.studyInstanceUid}]`,
		`(0020,000e) UI [${report.seriesInstanceUid}]`,
		'(0020,0010) SH [1]',
		'(0020,0011) IS [2]',
		'(0020,0013) IS [1]',
		'(0040,a040) CS [CONTAINER]',
		'(0040,a050) CS [SEPARATE]',
		'(0040,a491) CS [COMPLETE]',
		'(0040,a493) CS [UNVERIFIED]',
		...seq(0, TAG.conceptName, [
			codeLines(1, '113701', 'X-Ray Radiation Dose Report'),
		]),
		...seq(
			0,
			TAG.contentSequence,
			report.content.map((item) => itemDump(1, item)),
		),
	].join('\n');
}

const DAY = '20261214';

/** A CT report: two acquisitions (CTDIvol 12.5 and 9.8 mGy, DLP 450 and 300 mGy.cm), total DLP 750. */
export function ctReport(overrides: Partial<Report> = {}): Report {
	return {
		sopInstanceUid: '1.2.826.0.1.3680043.10.1139.2.1',
		studyInstanceUid: '1.2.826.0.1.3680043.10.1139.1',
		seriesInstanceUid: '1.2.826.0.1.3680043.10.1139.2',
		contentDate: DAY,
		contentTime: '153005',
		content: [
			text('121016', 'Device Observer Serial Number', 'SN-TEST-0042'),
			container(
				'113811',
				'CT Accumulated Dose Data',
				num('113812', 'Total Number of Irradiation Events', '2', '{events}'),
				num('113813', 'CT Dose Length Product Total', '750', 'mGy.cm'),
			),
			container(
				'113819',
				'CT Acquisition',
				uidref(
					'113769',
					'Irradiation Event UID',
					'1.2.826.0.1.3680043.10.1139.3.1',
				),
				codeItem('113820', 'CT Acquisition Type', 'Spiral Acquisition'),
				num('113830', 'Mean CTDIvol', '12.5', 'mGy'),
				num('113838', 'DLP', '450', 'mGy.cm'),
			),
			container(
				'113819',
				'CT Acquisition',
				uidref(
					'113769',
					'Irradiation Event UID',
					'1.2.826.0.1.3680043.10.1139.3.2',
				),
				codeItem('113820', 'CT Acquisition Type', 'Sequenced Acquisition'),
				num('113830', 'Mean CTDIvol', '9.8', 'mGy'),
				num('113838', 'DLP', '300', 'mGy.cm'),
			),
		],
		...overrides,
	};
}

/** A fluoroscopy report: DAP total 0.0125 Gy.m2 (125 Gy.cm2), 312.5 s of fluoroscopy, two events. */
export function fluoroReport(overrides: Partial<Report> = {}): Report {
	return {
		sopInstanceUid: '1.2.826.0.1.3680043.10.1139.4.1',
		studyInstanceUid: '1.2.826.0.1.3680043.10.1139.5',
		seriesInstanceUid: '1.2.826.0.1.3680043.10.1139.4',
		contentDate: DAY,
		contentTime: '101500',
		content: [
			container(
				'113702',
				'Accumulated X-Ray Dose Data',
				num('113722', 'Dose Area Product Total', '0.0125', 'Gy.m2'),
				num('113730', 'Total Fluoro Time', '312.5', 's'),
			),
			container(
				'113706',
				'Irradiation Event X-Ray Data',
				uidref(
					'113769',
					'Irradiation Event UID',
					'1.2.826.0.1.3680043.10.1139.6.1',
				),
				codeItem('113721', 'Irradiation Event Type', 'Fluoroscopy'),
				num('113724', 'Dose Area Product', '0.0100', 'Gy.m2'),
			),
			container(
				'113706',
				'Irradiation Event X-Ray Data',
				uidref(
					'113769',
					'Irradiation Event UID',
					'1.2.826.0.1.3680043.10.1139.6.2',
				),
				codeItem('113721', 'Irradiation Event Type', 'Stationary Acquisition'),
				num('113724', 'Dose Area Product', '0.0025', 'Gy.m2'),
			),
		],
		...overrides,
	};
}
