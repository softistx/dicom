import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { DEFAULT_UID_ROOT, isUidRoot } from './uid';

/**
 * Everything dicom-server reads from its environment, parsed once at start-up.
 * A missing or malformed value stops the process with one `ConfigError` that
 * names every refused variable (never a value), so a deploy fails at once and
 * completely instead of one variable per restart.
 */

const url = (protocols: readonly string[]) =>
	z.url().refine((value) => protocols.includes(new URL(value).protocol), {
		message: `must use ${protocols.join(' or ')}`,
	});

const secret = z.string().min(1);

const shape = z.object({
	PORT: z.coerce.number().int().min(1).max(65535).default(3000),
	NODE_ENV: z.string().default('production'),
	ORTHANC_URL: url(['http:', 'https:']),
	ORTHANC_REST_USER: z.string().min(1),
	ORTHANC_REST_PASSWORD: secret,
	ORTHANC_TIMEOUT_MS: z.coerce
		.number()
		.int()
		.min(100)
		.max(120_000)
		.default(5000),
	REDIS_URL: url(['redis:', 'rediss:']),
	S3_ENDPOINT: url(['http:', 'https:']),
	S3_REGION: z.string().min(1),
	S3_BUCKET: z.string().min(1),
	S3_ACCESS_KEY: secret,
	S3_SECRET_KEY: secret,
	/** The Clavix tenant issuer whose machine tokens are accepted. */
	CLAVIX_ISSUER: url(['https:', 'http:']),
	/** The dicom-server resource identifier at Clavix: a token's `aud` must contain it. */
	CLAVIX_AUDIENCE: z.string().min(1),
	/** The folder Orthanc's Worklists plugin reads (the shared `orthanc-worklists` volume). */
	WORKLIST_DIR: z.string().min(1).default('/var/lib/orthanc/worklists'),
	/** The instance's DICOM UID root for generated study UIDs; `2.25` needs no registered root. */
	DICOM_UID_ROOT: z.string().refine(isUidRoot).default(DEFAULT_UID_ROOT),
	/**
	 * AE title to organisation, a JSON object (`{"CT1":"org-1"}`): the fallback of
	 * the "images received" events when no worklist entry matches.
	 */
	AE_ORGANIZATIONS: z
		.string()
		.default('{}')
		.transform((value, ctx) => {
			try {
				return z.record(z.string(), z.string().min(1)).parse(JSON.parse(value));
			} catch {
				ctx.addIssue({
					code: 'custom',
					message: 'must be a JSON object of strings',
				});
				return z.NEVER;
			}
		}),
	/** Wait between two reads of Orthanc's change feed. */
	EVENTS_POLL_MS: z.coerce.number().int().min(100).max(60_000).default(2000),
	/** How long the "last emitted" markers of the event follower are kept (days). */
	EVENTS_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
	HEALTH_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(2000),
});

export interface Config {
	readonly port: number;
	readonly environment: string;
	readonly orthanc: {
		readonly url: string;
		readonly user: string;
		readonly password: string;
		readonly timeoutMs: number;
	};
	readonly redisUrl: string;
	readonly s3: {
		readonly endpoint: string;
		readonly region: string;
		readonly bucket: string;
		readonly accessKeyId: string;
		readonly secretAccessKey: string;
	};
	readonly clavix: { readonly issuer: string; readonly audience: string };
	readonly worklist: { readonly directory: string; readonly uidRoot: string };
	readonly aeOrganizations: Readonly<Record<string, string>>;
	readonly eventsPollMs: number;
	readonly eventsRetentionSeconds: number;
	readonly healthTimeoutMs: number;
}

/** Names of the variables that were refused; never their values. */
export class ConfigError extends Error {
	readonly variables: readonly string[];

	constructor(variables: readonly string[]) {
		super(`Invalid configuration: ${variables.join(', ')}`);
		this.name = 'ConfigError';
		this.variables = variables;
	}
}

type Source = Readonly<Record<string, string | undefined>>;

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

export function loadConfig(
	source: Source = process.env,
	readSecret: (path: string) => string = (path) => readFileSync(path, 'utf8'),
): Config {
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
	const parsed = shape.safeParse(cleaned);
	if (!parsed.success || unreadable.length > 0) {
		const names = new Set([
			...unreadable,
			...(parsed.success
				? []
				: parsed.error.issues.map((issue) => String(issue.path[0]))),
		]);
		throw new ConfigError([...names].sort());
	}
	const env = parsed.data;
	return {
		port: env.PORT,
		environment: env.NODE_ENV,
		orthanc: {
			url: env.ORTHANC_URL.replace(/\/+$/, ''),
			user: env.ORTHANC_REST_USER,
			password: env.ORTHANC_REST_PASSWORD,
			timeoutMs: env.ORTHANC_TIMEOUT_MS,
		},
		redisUrl: env.REDIS_URL,
		s3: {
			endpoint: env.S3_ENDPOINT,
			region: env.S3_REGION,
			bucket: env.S3_BUCKET,
			accessKeyId: env.S3_ACCESS_KEY,
			secretAccessKey: env.S3_SECRET_KEY,
		},
		clavix: { issuer: env.CLAVIX_ISSUER, audience: env.CLAVIX_AUDIENCE },
		worklist: { directory: env.WORKLIST_DIR, uidRoot: env.DICOM_UID_ROOT },
		aeOrganizations: env.AE_ORGANIZATIONS,
		eventsPollMs: env.EVENTS_POLL_MS,
		eventsRetentionSeconds: env.EVENTS_RETENTION_DAYS * 24 * 3600,
		healthTimeoutMs: env.HEALTH_TIMEOUT_MS,
	};
}
