import type { AuditEntry } from './audit';
import type { Hold } from './buffer';
import type { Code, ErrorStatus } from './refusals';

/** One authorised DICOMweb request and how it is answered and audited. */
export interface Exchange {
	readonly request: Request;
	// biome-ignore lint/suspicious/noExplicitAny: the framework's reply and set, passed through
	readonly reply: any;
	// biome-ignore lint/suspicious/noExplicitAny: same
	readonly set: any;
	// biome-ignore lint/suspicious/noExplicitAny: same
	readonly fail: (status: ErrorStatus, code: Code) => any;
	/** Writes the audit line of the request. */
	readonly done: (
		status: number,
		bytes: number,
		outcome: AuditEntry['outcome'],
	) => void;
	/** A slot for an answer held in memory. */
	readonly hold: Hold;
	/** Longest wait for Orthanc to start answering. */
	readonly timeoutMs: number | undefined;
}

/** How long a buffered answer may take to arrive, when no timeout is configured. */
export const BODY_DEADLINE_MS = 120_000;
