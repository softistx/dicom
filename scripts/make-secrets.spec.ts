import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
	chmodSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { makeSecrets } from '../deploy/make-secrets';

const script = resolve(import.meta.dir, '../deploy/make-secrets.ts');

const FORMATS = {
	['orthanc_rest_password']: /^[0-9a-f]{36}$/,
	['minio_root_user']: /^root-[0-9a-f]{8}$/,
	['minio_root_password']: /^[0-9a-f]{48}$/,
	['mc_config.json']: /^\{.*\}$/,
	['s3_access_key']: /^dicom-[0-9a-f]{8}$/,
	['s3_secret_key']: /^[0-9a-f]{36}$/,
};
const NAMES = Object.keys(FORMATS).sort();

let root: string;
let dir: string;

const read = (name: string) => readFileSync(join(dir, name), 'utf8');
const snapshot = () => Object.fromEntries(NAMES.map((n) => [n, read(n)]));
const mode = (path: string) => statSync(path).mode & 0o777;

/** Runs the function and returns the notices it gave. */
function generate(): string[] {
	const notices: string[] = [];
	makeSecrets(dir, (line) => notices.push(line));
	return notices;
}

const cli = (...args: string[]) => {
	const done = Bun.spawnSync([process.execPath, script, ...args], {
		cwd: root,
	});
	return {
		code: done.exitCode,
		stdout: done.stdout.toString(),
		stderr: done.stderr.toString(),
	};
};

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'make-secrets-'));
	dir = join(root, 'host/secrets');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('a fresh folder', () => {
	test('holds the six files, private, in their formats', () => {
		expect(generate()).toEqual([]);
		expect(mode(dir)).toBe(0o700);
		expect(mode(join(root, 'host'))).toBe(0o700);
		expect(readdirSync(dir).sort()).toEqual(NAMES);
		for (const [name, format] of Object.entries(FORMATS)) {
			expect(mode(join(dir, name))).toBe(0o600);
			expect(read(name)).toMatch(format);
		}
	});

	test('gives the root account to the bucket client, in this exact JSON', () => {
		generate();
		expect(read('mc_config.json')).toBe(
			`{"version":"10","aliases":{"local":{"url":"http://minio:9000","accessKey":"${read('minio_root_user')}","secretKey":"${read('minio_root_password')}","api":"S3v4","path":"auto"}}}`,
		);
	});
});

describe('a second run', () => {
	test('keeps every file byte for byte and says so', () => {
		generate();
		const before = snapshot();
		expect(generate().sort()).toEqual(
			NAMES.map((name) => `keeping existing ${name}`),
		);
		expect(snapshot()).toEqual(before);
	});

	test('rewrites only the s3 files when they hold the root account', () => {
		generate();
		writeFileSync(join(dir, 's3_access_key'), read('minio_root_user'));
		writeFileSync(join(dir, 's3_secret_key'), read('minio_root_password'));
		// Loosened for a trial: the new value must not land in a readable file.
		chmodSync(join(dir, 's3_secret_key'), 0o644);
		const before = snapshot();

		expect(generate()).toContain(
			"s3_access_key and s3_secret_key were MinIO's root account: replaced. Recreate the stack.",
		);

		const after = snapshot();
		expect(NAMES.filter((name) => after[name] !== before[name])).toEqual([
			's3_access_key',
			's3_secret_key',
		]);
		for (const name of ['s3_access_key', 's3_secret_key'] as const) {
			expect(read(name)).toMatch(FORMATS[name]);
			expect(mode(join(dir, name))).toBe(0o600);
		}
	});
});

describe('the command line', () => {
	test('writes the folder, names it and prints no value', () => {
		const done = cli('secrets');
		expect(done).toEqual({
			code: 0,
			stdout: 'secret files written to secrets\n',
			stderr: '',
		});
		expect(readdirSync(join(root, 'secrets')).sort()).toEqual(NAMES);
	});

	test('fails with its usage when the folder is missing', () => {
		const done = cli();
		expect(done.code).not.toBe(0);
		expect(done.stderr).toContain('usage: make-secrets.ts <folder>');
		expect(readdirSync(root)).toEqual([]);
	});
});
