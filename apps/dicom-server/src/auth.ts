import { requireScope } from '@softistx/alxia-clavix';

/** The scopes of the machine routes (docs/contract.md, "Authentication"). */
export const SCOPES = {
	tickets: 'dicom:tickets',
	worklist: 'dicom:worklist',
	import: 'dicom:import',
} as const;

/** A route of one family: `machineScope(SCOPES.tickets)` after the machine guard. */
export const machineScope = requireScope;

/**
 * The one Clavix issuer whose machine tokens are accepted, named by the first
 * label of its host as its tenant (a listed issuer needs a tenant name).
 */
export function acceptedIssuer(issuer: string): Record<string, string> {
	return { [issuer]: new URL(issuer).hostname.split('.')[0] ?? 'clavix' };
}
