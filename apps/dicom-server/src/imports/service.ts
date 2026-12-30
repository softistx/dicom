import {
	createHash,
	randomBytes,
	randomUUID,
	timingSafeEqual,
} from 'node:crypto';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createLogger } from '@softistx/telemetry';
import { z } from 'zod';
import { parseArchive } from './archive';
import { commitImport } from './commit';
import { STALE_COMMIT_MS } from './commit-study';
import {
	type Answer,
	describe,
	type ImportCode,
	type ImportContext,
	messages,
	refuse,
} from './context';
import { DicomError } from './dicom-read';
import { type ImportCaller, owns } from './owner';
import { removeSpool, spool } from './spool';
import type { ImportRecord } from './store';
import { ZipError } from './zip';

const log = createLogger('dicom-server.imports');

const createRequest = z.object({
	organizationId: z.string().min(1).max(256),
	subject: z.string().min(1).max(256),
});

const SCHEME = /^ImportTicket[ ]+([0-9a-f-]{36})\.([A-Za-z0-9_-]{43})$/i;
const MANIFEST = 'manifest.json';
/** An orphan in storage younger than this may belong to a record about to be written. */
const ORPHAN_GRACE_MS = 60 * 60 * 1000;

const hash = (secret: string) =>
	createHash('sha256').update(secret).digest('hex');

function sameHash(a: string, b: string): boolean {
	const left = Buffer.from(a, 'hex');
	const right = Buffer.from(b, 'hex');
	return left.length === right.length && timingSafeEqual(left, right);
}

const spoolPath = (context: ImportContext, importId: string) =>
	join(context.settings.tmpDir, `${importId}.zip`);

/** Everything held for an import, on every path that ends it. */
async function clean(context: ImportContext, importId: string) {
	await context.quarantine.purge(importId);
	await removeSpool(spoolPath(context, importId));
}

export interface ImportService {
	create(input: unknown, clientId: string): Promise<Answer>;
	upload(input: {
		importId: string;
		authorization: string | null;
		body: ReadableStream<Uint8Array> | null;
		contentLength: number | null;
	}): Promise<Answer>;
	/** An import of another client or organisation answers as an unknown one. */
	status(importId: string, caller: ImportCaller): Promise<Answer>;
	commit(
		importId: string,
		input: unknown,
		caller: ImportCaller,
	): Promise<Answer>;
	abort(importId: string, caller: ImportCaller): Promise<Answer>;
	/** The 24 h purge and the orphan sweep; returns what it removed. */
	sweep(): Promise<{ expired: number; orphans: number }>;
	readonly limits: { readonly maxBytes: number; readonly maxFiles: number };
}

export function createImportService(context: ImportContext): ImportService {
	const { store, locker, settings } = context;
	const ttl = () => settings.retentionSeconds + 7 * 24 * 3600;

	/** Moves the record out of `uploading` once, unless it was aborted meanwhile. */
	async function finish(
		importId: string,
		change: (record: ImportRecord) => ImportRecord,
	): Promise<ImportRecord | undefined> {
		return locker.run(importId, async () => {
			const record = await store.get(importId);
			if (record?.phase !== 'uploading') return undefined;
			const next = change(record);
			await store.put(next, ttl());
			return next;
		});
	}

	async function ingest(
		record: ImportRecord,
		body: ReadableStream<Uint8Array>,
	) {
		const { importId } = record;
		const path = spoolPath(context, importId);
		const controller = new AbortController();
		context.live.set(importId, controller);
		try {
			await spool(body, path, settings.maxBytes, controller.signal);
			const parsed = await parseArchive(
				Bun.file(path),
				importId,
				settings,
				context.quarantine,
			);
			if (parsed.instances.length === 0)
				throw new ZipError('import.unreadable', 'no DICOM instance found');
			await context.quarantine.putText(
				importId,
				MANIFEST,
				JSON.stringify({ instances: parsed.instances }),
			);
			const done = await finish(importId, (current) => ({
				...current,
				phase: 'parsed',
				phaseAt: context.now(),
				studies: parsed.studies.map((one) => ({
					...one,
					modalities: [...one.modalities],
				})),
				skipped: parsed.skipped,
				errors: [...parsed.errors],
			}));
			if (!done) {
				await clean(context, importId);
				return refuse(409, 'import.aborted');
			}
			log.info('import parsed', {
				importId,
				studies: parsed.studies.length,
				instances: parsed.instances.length,
			});
			return { status: 200, body: describe(done) } satisfies Answer;
		} catch (error) {
			const code: ImportCode =
				error instanceof ZipError
					? error.code
					: controller.signal.aborted
						? 'import.aborted'
						: error instanceof DicomError
							? 'import.unreadable'
							: 'import.unavailable';
			const unexpected =
				!(error instanceof ZipError) && !controller.signal.aborted;
			if (unexpected)
				log.warn('import upload failed', {
					importId,
					cause: error instanceof Error ? error.name : 'unknown',
				});
			await clean(context, importId).catch(() => undefined);
			await finish(importId, (current) => ({
				...current,
				phase: 'failed',
				phaseAt: context.now(),
				errors: [{ code, message: messages[code] }],
			})).catch(() => undefined);
			return code === 'import.too-large'
				? refuse(413, code)
				: code === 'import.aborted'
					? refuse(409, code)
					: code === 'import.unavailable'
						? refuse(503, code)
						: refuse(422, code);
		} finally {
			context.live.delete(importId);
			await removeSpool(path);
		}
	}

	return {
		limits: { maxBytes: settings.maxBytes, maxFiles: settings.maxFiles },

		async create(input, clientId) {
			const parsed = createRequest.safeParse(input);
			if (!parsed.success) return refuse(400, 'import.request');
			const importId = randomUUID();
			const secret = randomBytes(32).toString('base64url');
			const now = context.now();
			const expiresAt = now + settings.ticketTtlSeconds * 1000;
			await store.put(
				{
					importId,
					organizationId: parsed.data.organizationId,
					clientId,
					subject: parsed.data.subject,
					ticketHash: hash(secret),
					ticketExpiresAt: expiresAt,
					createdAt: now,
					phaseAt: now,
					phase: 'created',
					studies: [],
					skipped: null,
					errors: [],
					result: null,
				},
				ttl(),
			);
			return {
				status: 201,
				body: {
					importId,
					uploadTicket: `${importId}.${secret}`,
					expiresAt: new Date(expiresAt).toISOString(),
					maxBytes: settings.maxBytes,
					maxFiles: settings.maxFiles,
				},
			};
		},

		async upload({ importId, authorization, body, contentLength }) {
			const match = SCHEME.exec(authorization ?? '');
			const record = await store.get(importId);
			// One answer for a missing import and a wrong ticket: no import id is confirmed.
			if (
				!match ||
				match[1]?.toLowerCase() !== importId ||
				// Ownerless (written by an older server): nobody could ever read it.
				record?.clientId === undefined ||
				!sameHash(record.ticketHash, hash(match[2] ?? ''))
			)
				return refuse(401, 'import.ticket');
			if (context.now() > record.ticketExpiresAt)
				return refuse(401, 'import.ticket-expired');
			if (!body) return refuse(400, 'import.request');
			if (contentLength !== null && contentLength > settings.maxBytes)
				return refuse(413, 'import.too-large');
			const taken = await locker.run(importId, async () => {
				const current = await store.get(importId);
				if (current?.phase !== 'created') return undefined;
				const next: ImportRecord = {
					...current,
					phase: 'uploading',
					phaseAt: context.now(),
				};
				await store.put(next, ttl());
				return next;
			});
			if (!taken) return refuse(409, 'import.state');
			return ingest(taken, body);
		},

		async status(importId, caller) {
			const record = await store.get(importId);
			return record && owns(record, caller)
				? { status: 200, body: describe(record) }
				: refuse(404, 'import.not-found');
		},

		commit: (importId, input, caller) =>
			commitImport(context, importId, input, caller),

		async abort(importId, caller) {
			const outcome = await locker.run(importId, async () => {
				const record = await store.get(importId);
				if (!record || !owns(record, caller)) return 'missing' as const;
				if (
					record.phase === 'committing' &&
					context.now() - record.phaseAt < 15 * 60_000
				)
					return 'busy' as const;
				await store.delete(importId);
				return 'deleted' as const;
			});
			if (outcome === 'missing') return refuse(404, 'import.not-found');
			if (outcome === 'busy') return refuse(409, 'import.busy');
			context.live.get(importId)?.abort();
			await clean(context, importId);
			return { status: 204, body: null };
		},

		async sweep() {
			const cutoff = context.now() - settings.retentionSeconds * 1000;
			let expired = 0;
			for (const importId of await store.ids()) {
				const record = await store.get(importId);
				if (record && record.createdAt > cutoff) continue;
				// A committed import answers its result until its own TTL.
				if (record?.phase === 'committed') continue;
				const gone = await locker.run(importId, async () => {
					const current = await store.get(importId);
					if (current?.phase === 'committed') return false;
					if (
						current?.phase === 'committing' &&
						context.now() - current.phaseAt < STALE_COMMIT_MS
					)
						return false;
					await store.delete(importId);
					return true;
				});
				if (!gone) continue;
				context.live.get(importId)?.abort();
				await clean(context, importId);
				expired += 1;
			}
			let orphans = 0;
			for (const [importId, newest] of await context.quarantine.list()) {
				if (context.now() - newest < ORPHAN_GRACE_MS) continue;
				if (await store.get(importId)) continue;
				await context.quarantine.purge(importId);
				orphans += 1;
			}
			orphans += await sweepSpool(context);
			if (expired || orphans) log.info('import sweep', { expired, orphans });
			return { expired, orphans };
		},
	};
}

/** Spooled files whose import is gone or no longer uploading (a crash left them). */
async function sweepSpool(context: ImportContext): Promise<number> {
	let names: string[];
	try {
		names = await readdir(context.settings.tmpDir);
	} catch {
		return 0;
	}
	let removed = 0;
	for (const name of names) {
		const importId = name.endsWith('.zip') ? name.slice(0, -4) : null;
		if (!importId || context.live.has(importId)) continue;
		const record = await context.store.get(importId);
		if (record?.phase === 'uploading') {
			const info = await stat(join(context.settings.tmpDir, name)).catch(
				() => null,
			);
			if (info && context.now() - info.mtimeMs < 60 * 60 * 1000) continue;
		}
		await removeSpool(join(context.settings.tmpDir, name));
		removed += 1;
	}
	return removed;
}

const unavailable = async (): Promise<Answer> =>
	refuse(503, 'import.unavailable');

/** What a server without import storage answers on the import routes. */
export const disabledImports: ImportService = {
	create: unavailable,
	upload: unavailable,
	status: unavailable,
	commit: unavailable,
	abort: unavailable,
	sweep: async () => ({ expired: 0, orphans: 0 }),
	limits: { maxBytes: 1024, maxFiles: 0 },
};
