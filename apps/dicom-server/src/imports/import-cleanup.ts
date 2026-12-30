import { join } from 'node:path';
import type { ImportContext } from './context';
import { removeSpool } from './spool';

export const spoolPath = (context: ImportContext, importId: string) =>
	join(context.settings.tmpDir, `${importId}.zip`);

/** Everything held for an import, on every path that ends it. */
export async function clean(context: ImportContext, importId: string) {
	await context.quarantine.purge(importId);
	await removeSpool(spoolPath(context, importId));
}
