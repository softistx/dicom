import { readFileSync } from 'node:fs';
import type { z } from 'zod';
import { configShape } from './config-shape';
import { readVariables, type Source } from './config-source';

/**
 * Everything dicom-server reads from its environment, parsed once at start-up.
 * A missing or malformed value stops the process with one `ConfigError` that
 * names every refused variable (never a value), so a deploy fails at once and
 * completely instead of one variable per restart.
 */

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
		readonly uidRoot: string;
		readonly sweepMs: number;
	};
	readonly eventsPollMs: number;
	readonly eventsRetentionSeconds: number;
	readonly htj2k: {
		readonly enabled: boolean;
		readonly compressBin: string;
		readonly concurrency: number;
		readonly frameTimeoutMs: number;
		readonly jobTimeoutMs: number;
		readonly cpuSeconds: number;
		readonly memoryMb: number;
		readonly nice: number;
		readonly tmpDir: string;
	};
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

function toConfig(env: z.infer<typeof configShape>): Config {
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
			uidRoot: env.DICOM_UID_ROOT,
			sweepMs: env.IMPORT_SWEEP_MS,
		},
		eventsPollMs: env.EVENTS_POLL_MS,
		eventsRetentionSeconds: env.EVENTS_RETENTION_DAYS * 24 * 3600,
		htj2k: {
			enabled: env.HTJ2K_ENABLED,
			compressBin: env.HTJ2K_COMPRESS_BIN,
			concurrency: env.HTJ2K_CONCURRENCY,
			frameTimeoutMs: env.HTJ2K_FRAME_TIMEOUT_MS,
			jobTimeoutMs: env.HTJ2K_JOB_TIMEOUT_MS,
			cpuSeconds: env.HTJ2K_CPU_SECONDS,
			memoryMb: env.HTJ2K_MEMORY_MB,
			nice: env.HTJ2K_NICE,
			tmpDir: env.HTJ2K_TMP_DIR,
		},
		healthTimeoutMs: env.HEALTH_TIMEOUT_MS,
	};
}

export function loadConfig(
	source: Source = process.env,
	readSecret: (path: string) => string = (path) => readFileSync(path, 'utf8'),
): Config {
	const { cleaned, unreadable } = readVariables(source, readSecret);
	const parsed = configShape.safeParse(cleaned);
	if (!parsed.success || unreadable.length > 0) {
		const names = new Set([
			...unreadable,
			...(parsed.success
				? []
				: parsed.error.issues.map((issue) => String(issue.path[0]))),
		]);
		throw new ConfigError([...names].sort());
	}
	return toConfig(parsed.data);
}
