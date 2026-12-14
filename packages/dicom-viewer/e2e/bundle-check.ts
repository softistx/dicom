// Proves that a consuming page's main bundle grows only by the lazy stub:
// builds a fixture page that mounts <DicomViewer>, then checks that the entry
// chunk holds no Cornerstone or vtk.js code and that the viewer sits in a
// separate chunk loaded on demand. Run: bun e2e/bundle-check.ts
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { build } from 'vite';

const root = resolve(import.meta.dir, 'fixture');
const out = await mkdtemp(join(tmpdir(), 'dicom-viewer-bundle-'));
await writeIndex();
await build({
	root,
	logLevel: 'error',
	plugins: [react()],
	resolve: { alias: { events: 'events/events.js' } },
	build: { outDir: out, emptyOutDir: true, minify: true },
});

const assets = await readdir(join(out, 'assets'));
const js = assets.filter((name) => name.endsWith('.js'));
const sizes = new Map<string, number>();
for (const name of js)
	sizes.set(name, (await readFile(join(out, 'assets', name))).length);
const html = await readFile(join(out, 'index.html'), 'utf8');
const entry = js.find((name) => html.includes(name));
if (!entry) throw new Error('entry chunk not found in index.html');

const entrySource = await readFile(join(out, 'assets', entry), 'utf8');
const entrySize = sizes.get(entry) ?? 0;
const lazy = js.filter((name) => name !== entry);
const biggest = Math.max(0, ...lazy.map((name) => sizes.get(name) ?? 0));

let failed = 0;
function check(ok: boolean, label: string): void {
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`);
	if (!ok) failed += 1;
}
check(
	!/cornerstone|vtk\.js|vtkRenderer/i.test(entrySource),
	'entry chunk holds no Cornerstone or vtk.js code',
);
check(
	!html.includes(
		lazy.find((name) => (sizes.get(name) ?? 0) === biggest) ?? '\0',
	),
	'the viewer chunk is not preloaded by index.html',
);
check(
	biggest > 500_000,
	`the viewer lives in a separate lazy chunk (${(biggest / 1024).toFixed(0)} KiB)`,
);
check(
	entrySize < 300_000,
	`entry chunk is react + the lazy stub only (${(entrySize / 1024).toFixed(0)} KiB)`,
);
if (failed) process.exit(1);
console.log('bundle check passed');

async function writeIndex(): Promise<void> {
	await Bun.write(
		join(root, 'index.html'),
		'<!doctype html><html><head><meta charset="utf-8"><title>fixture</title></head><body><div id="root"></div><script type="module" src="./main.tsx"></script></body></html>\n',
	);
}
