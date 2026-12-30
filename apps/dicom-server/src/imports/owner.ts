import type { ImportRecord } from './store';

/** Who asks for an import: the machine token's client, and the organisation the call names. */
export interface ImportCaller {
	/** `client_id` of the verified machine token, never a value of the request. */
	readonly clientId: string;
	/** The `organizationId` query parameter, when the call carries it. */
	readonly organizationId?: string | undefined;
}

/**
 * Whether the caller may see this import. A record with no recorded client
 * (written by an older server) belongs to nobody: it is refused, and the
 * sweeper removes it on the usual retention.
 */
export function owns(record: ImportRecord, caller: ImportCaller): boolean {
	return (
		record.clientId !== undefined &&
		record.clientId === caller.clientId &&
		(caller.organizationId === undefined ||
			caller.organizationId === record.organizationId)
	);
}
