import { createLogger } from '@softistx/telemetry';
import { parseArchive } from './archive';
import {
	type Answer,
	describe,
	type ImportCode,
	type ImportContext,
	messages,
	recordTtlSeconds,
	refuse,
} from './context';
import { DicomError } from './dicom-read';
import { clean, spoolPath } from './import-cleanup';
import { removeSpool, spool } from './spool';
import type { ImportRecord } from './store';
import { ZipError } from './zip';

const log = createLogger('dicom-server.imports');

const MANIFEST = 'manifest.json';

/** Moves the record out of `uploading` once, unless it was aborted meanwhile. */
async function finish(
	context: ImportContext,
	importId: string,
	change: (record: ImportRecord) => ImportRecord,
): Promise<ImportRecord | undefined> {
	return context.locker.run(importId, async () => {
		const record = await context.store.get(importId);
		if (record?.phase !== 'uploading') return undefined;
		const next = change(record);
		await context.store.put(next, recordTtlSeconds(context.settings));
		return next;
	});
}

/** Spools the archive, reads it into quarantine and records what it holds. */
export async function ingestUpload(
	context: ImportContext,
	record: ImportRecord,
	body: ReadableStream<Uint8Array>,
) {
	const { importId } = record;
	const path = spoolPath(context, importId);
	const controller = new AbortController();
	context.live.set(importId, controller);
	try {
		await spool(body, path, context.settings.maxBytes, controller.signal);
		return await recordArchive(context, importId, path);
	} catch (error) {
		return await failUpload(context, importId, error, controller.signal);
	} finally {
		context.live.delete(importId);
		await removeSpool(path);
	}
}

async function recordArchive(
	context: ImportContext,
	importId: string,
	path: string,
): Promise<Answer> {
	const parsed = await parseArchive(
		Bun.file(path),
		importId,
		context.settings,
		context.quarantine,
	);
	if (parsed.instances.length === 0)
		throw new ZipError('import.unreadable', 'no DICOM instance found');
	await context.quarantine.putText(
		importId,
		MANIFEST,
		JSON.stringify({ instances: parsed.instances }),
	);
	const done = await finish(context, importId, (current) => ({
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
}

async function failUpload(
	context: ImportContext,
	importId: string,
	error: unknown,
	signal: AbortSignal,
): Promise<Answer> {
	const code: ImportCode =
		error instanceof ZipError
			? error.code
			: signal.aborted
				? 'import.aborted'
				: error instanceof DicomError
					? 'import.unreadable'
					: 'import.unavailable';
	const unexpected = !(error instanceof ZipError) && !signal.aborted;
	if (unexpected)
		log.warn('import upload failed', {
			importId,
			cause: error instanceof Error ? error.name : 'unknown',
		});
	await clean(context, importId).catch(() => undefined);
	await finish(context, importId, (current) => ({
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
}
