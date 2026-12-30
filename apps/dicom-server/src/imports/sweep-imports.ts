import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createLogger } from '@softistx/telemetry';
import { STALE_COMMIT_MS } from './commit-study';
import type { ImportContext } from './context';
import { clean } from './import-cleanup';
import { removeSpool } from './spool';

const log = createLogger('dicom-server.imports');

/** An orphan in storage younger than this may belong to a record about to be written. */
const ORPHAN_GRACE_MS = 60 * 60 * 1000;

/** The 24 h purge and the orphan sweep; returns what it removed. */
export async function sweepImports(context: ImportContext) {
	const expired = await purgeExpired(context);
	let orphans = 0;
	for (const [importId, newest] of await context.quarantine.list()) {
		if (context.now() - newest < ORPHAN_GRACE_MS) continue;
		if (await context.store.get(importId)) continue;
		await context.quarantine.purge(importId);
		orphans += 1;
	}
	orphans += await sweepSpool(context);
	if (expired || orphans) log.info('import sweep', { expired, orphans });
	return { expired, orphans };
}

/** Removes the imports past their retention, except a committed or committing one. */
async function purgeExpired(context: ImportContext): Promise<number> {
	const { store, locker, settings } = context;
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
	return expired;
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
