/**
 * Fails when Font Awesome Pro material lands in this public repository: a Pro
 * licence header, a Pro npm package or kit reference, or a
 * Pro-only sprite / font file name. It looks in every git-tracked file, in the
 * contents of each public package's `npm pack --dry-run`, in `docs/` and in a
 * built Storybook (`storybook-static`) when one exists.
 *
 * The patterns are assembled from fragments and written with escapes so that
 * this file never matches itself.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

export type Finding = { where: string; file: string; reason: string };

const FA = ['Font', 'Awesome'].join(' ');

const CONTENT_RULES: { reason: string; re: RegExp }[] = [
	{ reason: 'Pro licence banner', re: new RegExp(`${FA} Pro \\d`) },
	{
		reason: 'Pro commercial licence line',
		re: /fontawesome\.com\/license\s*\(Commercial/i,
	},
	{ reason: 'Pro package reference', re: /@fortawesome\/pro-/ },
	{ reason: 'Pro kit reference', re: /@awesome\.me\// },
	{ reason: 'Pro kit script', re: /kit\.fontawesome\.com/i },
];

// Styles that exist in Pro only: light, thin, duotone, sharp (not solid,
// regular or brands, which Free ships). A bare `light.css` is not Font
// Awesome, so the name rule needs a Font Awesome context: an `fa-` prefix or a
// sprites/webfonts/svgs folder. A Pro "solid" sprite shares its name with
// Free's, so it is caught by its banner or package reference only.
const STYLE = '(light|thin|duotone|sharp[\\w-]*)';
const PRO_FILE = new RegExp(
	`(^|[/\\\\])fa-${STYLE}(-\\d+)?(\\.min)?\\.(svg|css|woff2?|ttf|otf)$`,
	'i',
);
const PRO_SPRITE_DIR = new RegExp(
	`(^|[/\\\\])(sprites?|webfonts?|svgs)[/\\\\](.*[/\\\\])?${STYLE}(-\\d+)?(\\.min)?\\.(svg|woff2?|ttf|otf)$`,
	'i',
);

export function scanFile(root: string, rel: string, where: string): Finding[] {
	const found: Finding[] = [];
	if (PRO_FILE.test(rel) || PRO_SPRITE_DIR.test(rel)) {
		found.push({ where, file: rel, reason: 'Pro sprite or font file name' });
	}
	const abs = join(root, rel);
	let text: string;
	try {
		if (!statSync(abs).isFile()) return found;
		const buf = readFileSync(abs);
		text = buf.toString('latin1');
	} catch {
		return found;
	}
	for (const { reason, re } of CONTENT_RULES) {
		if (re.test(text)) found.push({ where, file: rel, reason });
	}
	return found;
}

export function scanFiles(
	root: string,
	files: string[],
	where: string,
): Finding[] {
	return files.flatMap((f) => scanFile(root, f, where));
}

export function trackedFiles(root: string): string[] {
	const r = spawnSync('git', ['ls-files', '-z'], {
		cwd: root,
		encoding: 'utf8',
	});
	if (r.status !== 0) throw new Error(`git ls-files failed: ${r.stderr}`);
	return r.stdout.split('\0').filter(Boolean);
}

function walk(dir: string, base: string): string[] {
	if (!existsSync(dir)) return [];
	return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
		e.isDirectory()
			? e.name === 'node_modules'
				? []
				: walk(join(dir, e.name), base)
			: [relative(base, join(dir, e.name))],
	);
}

/** The files `npm pack` would put in the tarball of the package at `dir`. */
export function packedFiles(dir: string): string[] {
	const r = spawnSync(
		'npm',
		['pack', '--dry-run', '--json', '--ignore-scripts'],
		{
			cwd: dir,
			encoding: 'utf8',
		},
	);
	if (r.status !== 0) throw new Error(`npm pack failed in ${dir}: ${r.stderr}`);
	const out = JSON.parse(r.stdout) as { files: { path: string }[] }[];
	return (out[0]?.files ?? []).map((f) => f.path);
}

export function publicPackageDirs(root: string): string[] {
	const dirs: string[] = [];
	for (const group of ['packages', 'apps']) {
		const base = join(root, group);
		if (!existsSync(base)) continue;
		for (const name of readdirSync(base)) {
			const pj = join(base, name, 'package.json');
			if (!existsSync(pj)) continue;
			if (JSON.parse(readFileSync(pj, 'utf8')).private !== true) {
				dirs.push(join(base, name));
			}
		}
	}
	return dirs;
}

export function verify(root: string): Finding[] {
	const findings: Finding[] = [];
	const tracked = trackedFiles(root);
	findings.push(...scanFiles(root, tracked, 'tracked file'));
	findings.push(...scanFiles(root, walk(join(root, 'docs'), root), 'docs/'));
	for (const dir of publicPackageDirs(root)) {
		const rel = relative(root, dir);
		const files = packedFiles(dir).map((f) => join(rel, f));
		findings.push(...scanFiles(root, files, `tarball of ${rel}`));
	}
	for (const sb of [
		'storybook-static',
		...publicPackageDirs(root).map((d) =>
			join(relative(root, d), 'storybook-static'),
		),
	]) {
		const abs = join(root, sb);
		if (existsSync(abs)) {
			findings.push(...scanFiles(root, walk(abs, root), 'built Storybook'));
		}
	}
	return findings;
}

if (import.meta.main) {
	const root = process.argv[2] ?? process.cwd();
	const findings = verify(root);
	if (findings.length > 0) {
		for (const f of findings) {
			console.error(`${f.where}: ${f.file}: ${f.reason}`);
		}
		console.error(
			`\n${findings.length} Font Awesome Pro finding(s). Pro assets never land in this repository.`,
		);
		process.exit(1);
	}
	console.log('verify-no-pro-icons: clean');
}
