import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Which organisation a received study belongs to (docs/contract.md): the
 * worklist entry matched by accession number first, else the sending AE
 * title's mapping, else none.
 */
export interface OrganizationResolver {
	resolve(input: {
		accessionNumber: string | null;
		aeTitle: string | null;
	}): Promise<string | null>;
}

/** The worklist sidecar name: the hex of the accession number (see worklist.ts). */
const sidecarName = (accessionNumber: string) =>
	`${Buffer.from(accessionNumber, 'utf8').toString('hex')}.json`;

async function worklistOrganization(
	directory: string,
	accessionNumber: string,
): Promise<string | null> {
	let raw: string;
	try {
		raw = await readFile(join(directory, sidecarName(accessionNumber)), 'utf8');
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
		throw error;
	}
	try {
		const { organizationId } = JSON.parse(raw) as { organizationId?: unknown };
		return typeof organizationId === 'string' && organizationId
			? organizationId
			: null;
	} catch {
		// A sidecar that is not JSON matches nothing; the AE mapping still applies.
		return null;
	}
}

export function createOrganizationResolver(options: {
	readonly worklistDirectory: string;
	/** AE title (case-sensitive, as DICOM compares it) to organisation. */
	readonly aeOrganizations: Readonly<Record<string, string>>;
}): OrganizationResolver {
	const byAe = new Map(Object.entries(options.aeOrganizations));
	return {
		async resolve({ accessionNumber, aeTitle }) {
			if (accessionNumber) {
				const matched = await worklistOrganization(
					options.worklistDirectory,
					accessionNumber,
				);
				if (matched) return matched;
			}
			return (aeTitle ? byAe.get(aeTitle) : undefined) ?? null;
		},
	};
}
