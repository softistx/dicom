import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
	/** Where a CD or zip upload is spooled while it is read (local disk, cleaned on every path). */
	IMPORT_TMP_DIR: z.string().min(1).default(join(tmpdir(), 'dicom-import')),
	/** The most bytes an import archive may hold once unpacked (and its upload may carry). */
	IMPORT_MAX_BYTES: z.coerce
		.number()
		.int()
		.min(1024)
		.default(4 * 1024 * 1024 * 1024),
	/** The most files an import archive may list. */
	IMPORT_MAX_FILES: z.coerce.number().int().min(1).max(65534).default(50_000),
	/** The largest single instance an import takes; one is held in memory when committed. */
	IMPORT_MAX_INSTANCE_BYTES: z.coerce
		.number()
		.int()
		.min(1024)
		.default(256 * 1024 * 1024),
	/** How long an upload ticket stays valid. */
	IMPORT_TICKET_TTL_SECONDS: z.coerce
		.number()
		.int()
		.min(60)
		.max(86_400)
		.default(3600),
	/** An import not committed is purged this long after it was created. */
	IMPORT_RETENTION_SECONDS: z.coerce.number().int().min(60).default(86_400),
	/** Wait between two runs of the import purge. */
	IMPORT_SWEEP_MS: z.coerce.number().int().min(1000).default(600_000),
	/** Wait between two reads of Orthanc's change feed. */
	EVENTS_POLL_MS: z.coerce.number().int().min(100).max(60_000).default(2000),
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
	readonly imports: {
		readonly tmpDir: string;
		readonly maxBytes: number;
		readonly maxFiles: number;
		readonly maxInstanceBytes: number;
		readonly ticketTtlSeconds: number;
		readonly retentionSeconds: number;
		readonly sweepMs: number;
	};
	readonly eventsPollMs: number;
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

export function loadConfig(source: Source = process.env): Config {
	// An empty variable counts as unset.
	const cleaned = Object.fromEntries(
		Object.entries(source).filter(
			([, value]) => value !== undefined && value !== '',
		),
	);
	const parsed = shape.safeParse(cleaned);
	if (!parsed.success) {
		const names = new Set(
			parsed.error.issues.map((issue) => String(issue.path[0])),
		);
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
		imports: {
			tmpDir: env.IMPORT_TMP_DIR,
			maxBytes: env.IMPORT_MAX_BYTES,
			maxFiles: env.IMPORT_MAX_FILES,
			maxInstanceBytes: env.IMPORT_MAX_INSTANCE_BYTES,
			ticketTtlSeconds: env.IMPORT_TICKET_TTL_SECONDS,
			retentionSeconds: env.IMPORT_RETENTION_SECONDS,
			sweepMs: env.IMPORT_SWEEP_MS,
		},
		eventsPollMs: env.EVENTS_POLL_MS,
		healthTimeoutMs: env.HEALTH_TIMEOUT_MS,
	};
}
