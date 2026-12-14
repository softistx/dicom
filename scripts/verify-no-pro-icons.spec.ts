import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verify } from './verify-no-pro-icons';

// The Pro-looking strings are built here and written to a temp repository at
// test time, so no tracked file of this repository holds one.
const proHeader = () =>
	[
		'/*!',
		` * ${['Font', 'Awesome'].join(' ')} Pro 6.7.2 by @fontawesome`,
		' */',
	].join('\n');

let root: string;

const git = (...args: string[]) =>
	Bun.spawnSync(['git', ...args], {
		cwd: root,
		stdout: 'ignore',
		stderr: 'ignore',
	});

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'no-pro-'));
	git('init', '-q');
	mkdirSync(join(root, 'packages/lib'), { recursive: true });
	mkdirSync(join(root, 'docs'));
	writeFileSync(
		join(root, 'packages/lib/package.json'),
		JSON.stringify({ name: 'lib', version: '1.0.0', files: ['index.js'] }),
	);
	writeFileSync(join(root, 'packages/lib/index.js'), 'export const a = 1;\n');
	writeFileSync(
		join(root, 'docs/guide.md'),
		'Icons come from the material package at runtime.\n',
	);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('this repository', () => {
	test('passes its own guard', () => {
		expect(verify(join(import.meta.dir, '..'))).toEqual([]);
	});
});

describe('verify', () => {
	test('a clean tree passes', () => {
		git('add', '.');
		expect(verify(root)).toEqual([]);
	});

	test('a seeded Pro header in a tracked file fails', () => {
		writeFileSync(join(root, 'packages/lib/icons.css'), proHeader());
		git('add', '.');
		const f = verify(root);
		expect(
			f.some((x) => x.where === 'tracked file' && x.file.endsWith('icons.css')),
		).toBe(true);
	});

	test('a seeded header in docs/ fails', () => {
		writeFileSync(
			join(root, 'docs/note.md'),
			`see ${['@fortawesome', 'pro-solid-svg-icons'].join('/')}`,
		);
		expect(verify(root).some((x) => x.where === 'docs/')).toBe(true);
	});

	test('a Pro header in a packed file fails the tarball check', () => {
		writeFileSync(join(root, 'packages/lib/index.js'), proHeader());
		const f = verify(root);
		expect(f.some((x) => x.where === 'tarball of packages/lib')).toBe(true);
	});

	test('a Pro sprite file name fails', () => {
		mkdirSync(join(root, 'docs/sprites'));
		writeFileSync(join(root, 'docs/sprites/duotone.svg'), '<svg/>');
		expect(verify(root).some((x) => x.reason.includes('file name'))).toBe(true);
	});

	test('a plain light.css is not a Pro file', () => {
		writeFileSync(join(root, 'docs/light.css'), 'a{}');
		git('add', '.');
		expect(verify(root)).toEqual([]);
	});

	test('a built Storybook is scanned', () => {
		mkdirSync(join(root, 'storybook-static'));
		writeFileSync(join(root, 'storybook-static/main.js'), proHeader());
		expect(verify(root).some((x) => x.where === 'built Storybook')).toBe(true);
	});
});
