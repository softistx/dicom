/**
 * Accession numbers belong to the consuming app; the DICOM attribute holding
 * one is a Short String (SH): at most 16 characters of the default character
 * repertoire, never a backslash (the value separator) and no control
 * character. The leading and trailing spaces of an SH value are not
 * significant, so a number that has any is refused rather than silently
 * trimmed.
 */

export const ACCESSION_NUMBER_MAX_LENGTH = 16;

/** Printable ASCII (space to tilde), without the backslash (DICOM's value separator). */
export function isPlainDicomText(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code < 0x20 || code > 0x7e || code === 0x5c) return false;
	}
	return true;
}

export type AccessionNumberProblem =
	| 'not-a-string'
	| 'empty'
	| 'too-long'
	| 'forbidden-character'
	| 'surrounding-space';

/** Why a value is not a usable accession number, or `null` when it is one. */
export function accessionNumberProblem(
	value: unknown,
): AccessionNumberProblem | null {
	if (typeof value !== 'string') return 'not-a-string';
	if (value.length === 0) return 'empty';
	if (value.length > ACCESSION_NUMBER_MAX_LENGTH) return 'too-long';
	if (!isPlainDicomText(value)) return 'forbidden-character';
	if (value !== value.trim()) return 'surrounding-space';
	return null;
}

export function isAccessionNumber(value: unknown): value is string {
	return accessionNumberProblem(value) === null;
}

/** Thrown before any call when an accession number is not a DICOM SH of at most 16 characters. */
export class InvalidAccessionNumberError extends Error {
	readonly problem: AccessionNumberProblem;

	constructor(problem: AccessionNumberProblem) {
		super(`Invalid accession number: ${problem}`);
		this.name = 'InvalidAccessionNumberError';
		this.problem = problem;
	}
}

export function assertAccessionNumber(value: unknown): asserts value is string {
	const problem = accessionNumberProblem(value);
	if (problem) throw new InvalidAccessionNumberError(problem);
}
