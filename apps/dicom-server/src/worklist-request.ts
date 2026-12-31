import { isPlainDicomText } from '@softistx/dicom';
import { z } from 'zod';
import { isUid } from './uid';

export const START =
	/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar date, not only the right shape. */
function isCalendarDate(y: number, m: number, d: number): boolean {
	const date = new Date(Date.UTC(y, m - 1, d));
	return (
		date.getUTCFullYear() === y &&
		date.getUTCMonth() === m - 1 &&
		date.getUTCDate() === d
	);
}
function validDate(value: string): boolean {
	const [y, m, d] = value.split('-').map(Number);
	return isCalendarDate(y ?? 0, m ?? 0, d ?? 0);
}
function validStart(value: string): boolean {
	const m = START.exec(value);
	if (!m) return false;
	const [y, mo, d, h, mi, s] = m.slice(1).map((v) => Number(v ?? 0));
	return (
		isCalendarDate(y ?? 0, mo ?? 0, d ?? 0) &&
		(h ?? 0) < 24 &&
		(mi ?? 0) < 60 &&
		(s ?? 0) < 60
	);
}

const text = (max: number) => z.string().min(1).max(max).refine(noBackslash);
// A backslash separates values in DICOM and control characters are not text.
// biome-ignore lint/suspicious/noControlCharactersInRegex: that is the point
const CONTROL = /[\u0000-\u001F\u007F]/;
function noBackslash(value: string) {
	return !value.includes('\\') && !CONTROL.test(value);
}
// Component names may not carry the PN separators.
const name = (max: number) => text(max).refine((value) => !/[\^=]/.test(value));

export const worklistBody = z.strictObject({
	organizationId: text(128),
	accessionNumber: z.string(),
	patient: z.strictObject({
		id: text(64),
		issuer: text(64),
		familyName: name(64),
		givenName: name(64),
		birthDate: z.string().regex(DATE).refine(validDate),
		sex: z.enum(['M', 'F', 'O']),
	}),
	procedure: z.strictObject({ code: text(16), description: text(64) }),
	modality: z.string().regex(/^[A-Z]{2}$/),
	stationAeTitle: z.string().min(1).max(16).refine(isPlainDicomText).optional(),
	scheduledStart: z.string().regex(START).refine(validStart),
	priority: z.enum(['routine', 'urgent', 'stat']),
	// A DICOM person name as the app has it (`Family^Given`); `=` would start another representation.
	requestingPhysician: text(64).refine((value) => !value.includes('=')),
	studyInstanceUid: z.string().refine(isUid).optional(),
});

export type WorklistRequest = z.infer<typeof worklistBody>;
