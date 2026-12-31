import { commitImport } from './commit';
import { type Answer, describe, type ImportContext, refuse } from './context';
import { createImport } from './create-import';
import { clean } from './import-cleanup';
import { type ImportCaller, owns } from './owner';
import { sweepImports } from './sweep-imports';
import { type Upload, uploadImport } from './upload-import';

export interface ImportService {
	create(input: unknown, clientId: string): Promise<Answer>;
	upload(input: Upload): Promise<Answer>;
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

async function abortImport(
	context: ImportContext,
	importId: string,
	caller: ImportCaller,
): Promise<Answer> {
	const { store, locker } = context;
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
}

export function createImportService(context: ImportContext): ImportService {
	const { store, settings } = context;
	return {
		limits: { maxBytes: settings.maxBytes, maxFiles: settings.maxFiles },
		create: (input, clientId) => createImport(context, input, clientId),
		upload: (input) => uploadImport(context, input),

		async status(importId, caller) {
			const record = await store.get(importId);
			return record && owns(record, caller)
				? { status: 200, body: describe(record) }
				: refuse(404, 'import.not-found');
		},

		commit: (importId, input, caller) =>
			commitImport(context, importId, input, caller),
		abort: (importId, caller) => abortImport(context, importId, caller),
		sweep: () => sweepImports(context),
	};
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
