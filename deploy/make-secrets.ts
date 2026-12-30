#!/usr/bin/env bun
/**
 * Generates the secret files of the imaging stack into a folder, once.
 *   bun deploy/make-secrets.ts /opt/dicom/secrets
 * Keeps an existing file (rotate by hand, see docs/deploy.md), except an app
 * account that is still MinIO's root account.
 * Values are random and never printed. Files are mode 0600; run as root (or
 * with sudo) so they can be handed to the uids that read them:
 *   1000   dicom-server (the bun user) and Orthanc
 *   65532  MinIO (Chainguard image) and its root account
 * As a non-root user the files stay yours (fine for a trial, not for a host).
 *
 * Only `node:` built-ins and Bun: this file can be copied alone to a host.
 */
import { randomBytes } from 'node:crypto';
import {
	chmodSync,
	chownSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

const APP_UID = 1000;
const MINIO_UID = 65532;

const random = (bytes: number) => randomBytes(bytes).toString('hex');

/** Writes the missing secret files into `dir`; `warn` gets the notices. */
export function makeSecrets(
	dir: string,
	warn: (line: string) => void = console.error,
): void {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	chmodSync(dir, 0o700);

	const path = (name: string) => join(dir, name);
	// Without its trailing newlines, as a file rotated by hand may have some.
	const read = (name: string) =>
		readFileSync(path(name), 'utf8').replace(/\n+$/, '');

	const write = (name: string, uid: number, content: string) => {
		const file = path(name);
		if (existsSync(file)) {
			warn(`keeping existing ${name}`);
			return;
		}
		writeFileSync(file, content, { mode: 0o600, flag: 'wx' });
		// The umask may have narrowed the mode.
		chmodSync(file, 0o600);
		if (process.getuid?.() === 0) chownSync(file, uid, uid);
	};

	// The mode of an existing file does not change when it is written over, so
	// it is set before the new value goes in. The owner stays.
	const replace = (name: string, content: string) => {
		const file = path(name);
		if (existsSync(file)) chmodSync(file, 0o600);
		writeFileSync(file, content, { mode: 0o600 });
	};

	write('orthanc_rest_password', APP_UID, random(18));
	// MinIO's root, for the server and the one-shot that sets the bucket up.
	write('minio_root_user', MINIO_UID, `root-${random(4)}`);
	write('minio_root_password', MINIO_UID, random(24));
	write(
		'mc_config.json',
		MINIO_UID,
		JSON.stringify({
			version: '10',
			aliases: {
				local: {
					url: 'http://minio:9000',
					accessKey: read('minio_root_user'),
					secretKey: read('minio_root_password'),
					api: 'S3v4',
					path: 'auto',
				},
			},
		}),
	);
	// The account of Orthanc and dicom-server, allowed the bucket only. A folder
	// made before it existed holds the root account in s3_*: those two files are
	// rewritten (root keeps its values in minio_root_*, so nothing is lost).
	if (
		existsSync(path('s3_access_key')) &&
		readFileSync(path('s3_access_key')).equals(
			readFileSync(path('minio_root_user')),
		)
	) {
		replace('s3_access_key', `dicom-${random(4)}`);
		replace('s3_secret_key', random(18));
		warn(
			"s3_access_key and s3_secret_key were MinIO's root account: replaced. Recreate the stack.",
		);
	}
	write('s3_access_key', APP_UID, `dicom-${random(4)}`);
	write('s3_secret_key', APP_UID, random(18));
}

if (import.meta.main) {
	const dir = process.argv[2];
	if (!dir) {
		console.error('usage: make-secrets.ts <folder>');
		process.exit(1);
	}
	makeSecrets(dir);
	console.log(`secret files written to ${dir}`);
}
