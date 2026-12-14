import { createWriteStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ZipError } from './zip';

/**
 * Writes an upload to a file as it arrives, never holding it in memory, and
 * stops with `import.too-large` the moment it passes `maxBytes` (whatever the
 * `Content-Length` said). The file is created exclusively (an existing path is
 * an error) and readable by this process only.
 */
export async function spool(
	body: ReadableStream<Uint8Array>,
	path: string,
	maxBytes: number,
	signal: AbortSignal,
): Promise<number> {
	await mkdir(dirname(path), { recursive: true, mode: 0o700 });
	let total = 0;
	const counter = new Transform({
		transform(chunk: Buffer, _encoding, done) {
			total += chunk.length;
			if (total > maxBytes)
				done(new ZipError('import.too-large', 'upload over the size cap'));
			else done(null, chunk);
		},
	});
	await pipeline(
		Readable.fromWeb(body as unknown as Parameters<typeof Readable.fromWeb>[0]),
		counter,
		createWriteStream(path, { flags: 'wx', mode: 0o600 }),
		{ signal },
	);
	return total;
}

/** Removes a spooled file; absent is fine. */
export const removeSpool = (path: string) =>
	rm(path, { force: true }).catch(() => undefined);
