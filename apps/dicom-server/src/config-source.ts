export type Source = Readonly<Record<string, string | undefined>>;

/**
 * Secrets that may come from a file: `NAME_FILE` names a file (a Docker or
 * Compose secret, `/run/secrets/...`) whose content, without its trailing
 * newline, is the value. The file wins over `NAME`.
 */
const FILE_SECRETS = [
	'ORTHANC_REST_PASSWORD',
	'S3_ACCESS_KEY',
	'S3_SECRET_KEY',
] as const;

/** The variables to validate, and the `*_FILE` ones that could not be read. */
export function readVariables(
	source: Source,
	readSecret: (path: string) => string,
): { cleaned: Record<string, string>; unreadable: string[] } {
	// An empty variable counts as unset.
	const cleaned: Record<string, string> = Object.fromEntries(
		Object.entries(source).filter(
			(entry): entry is [string, string] =>
				entry[1] !== undefined && entry[1] !== '',
		),
	);
	const unreadable: string[] = [];
	for (const name of FILE_SECRETS) {
		const path = cleaned[`${name}_FILE`];
		if (path === undefined) continue;
		try {
			cleaned[name] = readSecret(path).replace(/\r?\n$/, '');
		} catch {
			unreadable.push(`${name}_FILE`);
		}
	}
	return { cleaned, unreadable };
}
