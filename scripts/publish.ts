#!/usr/bin/env bun
/**
 * Publishes every public workspace package whose version is not on npmjs yet,
 * in dependency order, with `bun publish`, from CI only (`publish.yml`).
 *
 * - registry.npmjs.org and nothing else; the token is `$NPM_TOKEN` (the org
 *   secret), handed to `bun publish` through a throwaway bunfig that holds
 *   `$NPM_TOKEN`, never its value. Nothing is written to `~/.npmrc`.
 * - Each package's `publishConfig.access` (`public` or `restricted`) is kept:
 *   `@softistx/dicom` is public, `@softistx/dicom-viewer` restricted.
 * - Idempotent: a version already on npmjs is skipped, so a re-run resumes.
 * - `--dry-run` publishes nothing: it checks the entry points on disk, runs
 *   `npm pack --dry-run` (the files a tarball would hold) and
 *   `bun publish --dry-run`. A package never published before is flagged,
 *   since its first publish deserves a look at that file list (no secret, no
 *   private name, no licensed asset).
 * - Never builds: run `bun run build` first.
 */

import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { $ } from 'bun';

const REGISTRY = 'https://registry.npmjs.org/';
const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');

export type Pkg = {
	name: string;
	version: string;
	dir: string;
	access: 'public' | 'restricted';
	deps: Set<string>;
};

export async function readPackages(root: string = ROOT): Promise<Pkg[]> {
	const pkgs: Pkg[] = [];
	const glob = new Bun.Glob('{packages,apps}/*/package.json');
	for (const rel of [...glob.scanSync(root)].sort()) {
		const m = await Bun.file(join(root, rel)).json();
		if (m.private) continue;
		const access = m.publishConfig?.access;
		if (access !== 'public' && access !== 'restricted') {
			throw new Error(
				`${m.name}: publishConfig.access must be "public" or "restricted"`,
			);
		}
		const deps = new Set<string>();
		for (const field of ['dependencies', 'peerDependencies']) {
			for (const dep of Object.keys(m[field] ?? {})) {
				if (dep.startsWith('@softistx/')) deps.add(dep);
			}
		}
		pkgs.push({
			name: m.name,
			version: m.version,
			dir: join(root, rel.replace(/\/package\.json$/, '')),
			access,
			deps,
		});
	}
	return pkgs;
}

/** Dependencies first, so a consumer is never on the registry before its dependency. */
export function inDependencyOrder(pkgs: Pkg[]): Pkg[] {
	const byName = new Map(pkgs.map((p) => [p.name, p]));
	const done = new Set<string>();
	const order: Pkg[] = [];
	while (order.length < pkgs.length) {
		const ready = pkgs.filter(
			(p) =>
				!done.has(p.name) &&
				[...p.deps].every((d) => !byName.has(d) || done.has(d)),
		);
		if (ready.length === 0) {
			const stuck = pkgs.filter((p) => !done.has(p.name)).map((p) => p.name);
			throw new Error(`dependency cycle between: ${stuck.join(', ')}`);
		}
		for (const p of ready) {
			order.push(p);
			done.add(p.name);
		}
	}
	return order;
}

export type Presence = 'version' | 'package' | 'none';

/**
 * What npmjs holds: `version` (this exact version), `package` (the package
 * exists, this version does not) or `none` (404, never published). Anything
 * else (401, 403, 5xx, an unreadable document) throws rather than letting a
 * publish try a version that may exist. `token` is sent when given: a
 * restricted package is invisible without it.
 */
export async function presenceOnNpm(
	name: string,
	version: string,
	token: string | undefined,
	fetcher: typeof fetch = fetch,
): Promise<Presence> {
	const res = await fetcher(`${REGISTRY}${name.replace('/', '%2F')}`, {
		headers: token ? { authorization: `Bearer ${token}` } : {},
	}).catch((error: unknown) => {
		throw new Error(
			`${name}: npmjs did not answer (${error instanceof Error ? error.message : String(error)})`,
		);
	});
	if (res.status === 404) return 'none';
	if (!res.ok) throw new Error(`${name}: npmjs answered ${res.status}`);
	const doc = (await res.json().catch(() => null)) as {
		versions?: unknown;
	} | null;
	const versions = doc?.versions;
	if (typeof versions !== 'object' || versions === null) {
		throw new Error(`${name}: npmjs answered an unreadable document`);
	}
	return (versions as Record<string, unknown>)[version] !== undefined
		? 'version'
		: 'package';
}

/** The `main`, `types`, `bin` and `exports` targets that are not on disk. */
export async function missingEntryPoints(dir: string): Promise<string[]> {
	const manifest = await Bun.file(join(dir, 'package.json')).json();
	const targets = new Set<string>();
	const walk = (value: unknown): void => {
		if (typeof value === 'string') targets.add(value);
		else if (value && typeof value === 'object')
			for (const v of Object.values(value)) walk(v);
	};
	for (const key of ['main', 'module', 'types', 'bin', 'exports']) {
		walk(manifest[key]);
	}
	const missing: string[] = [];
	for (const target of targets) {
		if (target.includes('*') || !target.startsWith('./')) continue;
		const exists = await stat(join(dir, target)).then(
			() => true,
			() => false,
		);
		if (!exists) missing.push(target);
	}
	return missing;
}

async function publishOne(
	pkg: Pkg,
	dryRun: boolean,
	token: string | undefined,
): Promise<'published' | 'skipped' | 'failed'> {
	const id = `${pkg.name}@${pkg.version}`;
	let presence: Presence;
	try {
		presence = await presenceOnNpm(pkg.name, pkg.version, token);
	} catch (error) {
		console.error(`  FAILED    ${id}: ${(error as Error).message}`);
		return 'failed';
	}
	if (presence === 'version') {
		console.log(`  skip      ${id} (already on npmjs)`);
		return 'skipped';
	}
	const absent = await missingEntryPoints(pkg.dir);
	if (absent.length > 0) {
		console.error(
			`  FAILED    ${id}: entry points missing (${absent.join(', ')}); run \`bun run build\` first`,
		);
		return 'failed';
	}
	if (dryRun) {
		if (presence === 'none') {
			console.log(
				`  FIRST     ${id} was never published (${pkg.access}): read the file list below before its first publish`,
			);
		}
		const pack = await $`npm pack --dry-run`.cwd(pkg.dir).quiet().nothrow();
		console.log(`${pack.stdout}${pack.stderr}`.trimEnd());
		if (pack.exitCode !== 0) {
			console.error(`  FAILED    ${id}: npm pack --dry-run`);
			return 'failed';
		}
	}
	if (!dryRun && !token) {
		console.error(`  FAILED    ${id}: NPM_TOKEN is unset`);
		return 'failed';
	}
	const tmp = await mkdtemp(join(tmpdir(), 'dicom-publish-'));
	try {
		const config = join(tmp, 'bunfig.toml');
		// The file holds the variable's name, never the token.
		await writeFile(
			config,
			`[install.scopes]\n"@softistx" = { url = "${REGISTRY}", token = "$NPM_TOKEN" }\n`,
			{ mode: 0o600 },
		);
		const result =
			await $`bun publish --config=${config} --registry=${REGISTRY} --access=${pkg.access} ${dryRun ? ['--dry-run'] : []}`
				.cwd(pkg.dir)
				.quiet()
				.nothrow();
		if (result.exitCode !== 0) {
			console.error(`  FAILED    ${id}`);
			console.error(`${result.stdout}${result.stderr}`.trim());
			return 'failed';
		}
	} finally {
		await rm(tmp, { recursive: true, force: true });
	}
	console.log(
		dryRun
			? `  dry-run   ${id} would publish (${pkg.access})`
			: `  published ${id}`,
	);
	return 'published';
}

async function main(): Promise<void> {
	const dryRun = process.argv.includes('--dry-run');
	const token = process.env['NPM_TOKEN'] || undefined;
	const packages = inDependencyOrder(await readPackages());
	const counts = { published: 0, skipped: 0, failed: 0 };
	for (const pkg of packages) {
		counts[await publishOne(pkg, dryRun, token)]++;
	}
	console.log(
		`\n${counts.published} ${dryRun ? 'would publish' : 'published'}, ${counts.skipped} already up to date, ${counts.failed} failed.`,
	);
	if (counts.failed > 0) process.exit(1);
}

if (import.meta.main) {
	await main();
}
