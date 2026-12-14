import { createImportsClient, type ImportsClient } from './imports';

/** Ticket limits of docs/contract.md ("Tickets"). */
export const TICKET_DEFAULT_TTL_SECONDS = 300;
export const TICKET_MAX_TTL_SECONDS = 900;
export const TICKET_MAX_STUDIES = 10;

export type TicketScope = 'view' | 'download';

export interface TicketSubject {
	readonly kind: 'staff' | 'patient';
	readonly id: string;
}

export interface CreateTicketInput {
	readonly organizationId: string;
	readonly scope: TicketScope;
	/** One to ten studies: the study and its priors. */
	readonly studyInstanceUids: readonly string[];
	readonly subject: TicketSubject;
	/** Default 300, at most 900. */
	readonly ttlSeconds?: number;
}

export interface Ticket {
	readonly ticketId: string;
	/** The opaque ticket the viewer sends as `X-Dicom-Ticket`. */
	readonly ticket: string;
	/** ISO 8601. */
	readonly expiresAt: string;
}

/** An error answer of dicom-server (`{ code, message }`), or a refused call before it was sent. */
export class DicomError extends Error {
	readonly code: string;
	readonly status: number;

	constructor(code: string, message: string, status: number) {
		super(message);
		this.name = 'DicomError';
		this.code = code;
		this.status = status;
	}
}

export interface DicomClientOptions {
	/** The dicom-server origin, without `/v1`. */
	readonly baseUrl: string;
	/** A Clavix machine token (client credentials) with the scopes the calls need. */
	readonly token: () => string | Promise<string>;
	readonly fetch?: typeof fetch;
	readonly timeoutMs?: number;
}

export interface DicomClient {
	/** `POST /v1/tickets` (scope `dicom:tickets`). */
	createTicket(input: CreateTicketInput): Promise<Ticket>;
	/** `DELETE /v1/tickets/{ticketId}`; revoking an unknown or revoked ticket is not an error. */
	revokeTicket(ticketId: string): Promise<void>;
	/** The import staging API (`/v1/imports`, scope `dicom:import`). */
	readonly imports: ImportsClient;
}

const UID = /^[0-9]+(\.[0-9]+)*$/;

function checkInput(input: CreateTicketInput): void {
	const refuse = (code: string, message: string) => {
		throw new DicomError(code, message, 400);
	};
	if (
		input.studyInstanceUids.length < 1 ||
		input.studyInstanceUids.length > TICKET_MAX_STUDIES
	)
		refuse(
			'ticket.request',
			`A ticket holds 1 to ${TICKET_MAX_STUDIES} studies.`,
		);
	if (input.studyInstanceUids.some((uid) => uid.length > 64 || !UID.test(uid)))
		refuse('ticket.request', 'A study instance UID is malformed.');
	if (
		input.ttlSeconds !== undefined &&
		(!Number.isInteger(input.ttlSeconds) ||
			input.ttlSeconds < 1 ||
			input.ttlSeconds > TICKET_MAX_TTL_SECONDS)
	)
		refuse(
			'ticket.ttl',
			`ttlSeconds must be between 1 and ${TICKET_MAX_TTL_SECONDS}.`,
		);
}

export function createDicomClient(options: DicomClientOptions): DicomClient {
	const doFetch = options.fetch ?? fetch;
	const base = options.baseUrl.replace(/\/+$/, '');

	async function send(
		method: string,
		path: string,
		body?: unknown,
	): Promise<Response> {
		const response = await doFetch(`${base}${path}`, {
			method,
			headers: {
				authorization: `Bearer ${await options.token()}`,
				...(body === undefined ? {} : { 'content-type': 'application/json' }),
			},
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
			signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
		});
		if (response.ok) return response;
		const failure = (await response.json().catch(() => null)) as {
			code?: string;
			message?: string;
		} | null;
		throw new DicomError(
			failure?.code ?? `http.${response.status}`,
			failure?.message ?? `dicom-server answered ${response.status}`,
			response.status,
		);
	}

	return {
		imports: createImportsClient(send),
		async createTicket(input) {
			checkInput(input);
			const response = await send('POST', '/v1/tickets', input);
			return (await response.json()) as Ticket;
		},
		async revokeTicket(ticketId) {
			await send('DELETE', `/v1/tickets/${encodeURIComponent(ticketId)}`);
		},
	};
}
