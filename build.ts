/**
 * The build for every workspace of this repository.
 *
 * Each one runs `bun run ../../build.ts` from its own directory and declares
 * its entry points under `nxgt.entrypoints` (default `src/index.ts`) and,
 * for an app, its runtime under `nxgt.target` (`node` by default, `bun`).
 *
 *   - JavaScript from `Bun.build` with `packages: 'external'`: a library never
 *     bundles its dependencies (two copies of a class break `instanceof`).
 *   - Declarations from `tsc --emitDeclarationOnly` against
 *     `tsconfig.build.json`, which leaves the specs out. An app has none
 *     (`nxgt.declarations: false`).
 *
 * `dist/` is emptied first: what ships is exactly what this build wrote.
 */

import { rm } from 'node:fs/promises';
import { $ } from 'bun';

const pkg = await Bun.file('package.json').json();
const name: string = pkg.name;
const entrypoints: string[] = pkg.nxgt?.entrypoints ?? ['src/index.ts'];
const target: 'node' | 'bun' = pkg.nxgt?.target ?? 'node';
const declarations: boolean = pkg.nxgt?.declarations ?? true;

await rm('dist', { recursive: true, force: true });

const result = await Bun.build({
	entrypoints,
	outdir: 'dist',
	root: 'src',
	target,
	format: 'esm',
	packages: 'external',
	splitting: true,
	sourcemap: 'linked',
	naming: { entry: '[dir]/[name].[ext]', chunk: 'chunks/[name]-[hash].[ext]' },
});

if (!result.success) {
	console.error(`${name}: build failed`);
	for (const log of result.logs) console.error(log);
	process.exit(1);
}

if (declarations) {
	const tsc = await $`bunx tsc -p tsconfig.build.json --emitDeclarationOnly`
		.quiet()
		.nothrow();
	if (tsc.exitCode !== 0) {
		console.error(`${name}: declarations failed`);
		console.error(tsc.stdout.toString(), tsc.stderr.toString());
		process.exit(1);
	}
}

// Every `types` the manifest points at must exist, or the package ships
// without declarations and each consumer fails with TS7016.
const typesPaths = new Set<string>();
function collectTypes(value: unknown, key?: string): void {
	if (typeof value === 'string') {
		if (key === 'types' || key === 'typings') typesPaths.add(value);
		return;
	}
	if (value === null || typeof value !== 'object') return;
	for (const [k, v] of Object.entries(value)) collectTypes(v, k);
}
collectTypes(pkg.exports);
collectTypes({ types: pkg.types, typings: pkg.typings });
const missing: string[] = [];
for (const path of typesPaths) {
	if (!(await Bun.file(path).exists())) missing.push(path);
}
if (missing.length > 0) {
	console.error(`${name}: missing declarations: ${missing.join(', ')}`);
	process.exit(1);
}

console.log(`${name}: ${result.outputs.length} artifact(s)`);
