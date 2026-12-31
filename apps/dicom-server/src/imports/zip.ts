import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32, createInflateRaw } from 'node:zlib';

/**
 * A small, defensive ZIP reader over a file on disk (never in memory).
 *
 * It reads the central directory at the end of the archive, then streams each
 * entry on demand. Hostile archives are the normal case here, so:
 *
 * - **Entry names are never paths.** Nothing in this module (or its caller)
 *   writes under a name from the archive: an extracted entry goes to a file
 *   whose name the server chose. Names with `..`, a leading slash, a drive
 *   letter, a backslash or a NUL are still flagged, so the import can count them.
 * - **Sizes are caps, enforced while streaming.** The entry count and the sum
 *   of the declared sizes are checked on the directory; each entry is then
 *   inflated through a counter that stops at the size it declared (a lying
 *   entry is a bomb) and the caller charges the bytes against its own budget.
 * - **No zip64, no encryption, no multi-disk archive.** They are refused
 *   (`import.unreadable`), not guessed at. Symbolic links are reported, never
 *   followed.
 */

import { view, type ZipEntry, ZipError } from './zip-directory';

export {
	isUnsafeName,
	readZipDirectory,
	type ZipCode,
	type ZipDirectory,
	type ZipEntry,
	ZipError,
	type ZipLimits,
} from './zip-directory';

const LOCAL = 0x04034b50;

/**
 * The entry's bytes, inflated as they are read. It stops with `import.too-large`
 * the moment more bytes come out than the entry declared, and with
 * `import.unreadable` for a bad local header, a size or a CRC that does not
 * match. Breaking out of the loop early (a prefix read) stops the inflation.
 */
export async function* entryBytes(
	file: Blob,
	entry: ZipEntry,
	dataLimit: number,
): AsyncGenerator<Uint8Array> {
	if (entry.localOffset + 30 > dataLimit)
		throw new ZipError('import.unreadable', 'bad local header');
	const header = await file
		.slice(entry.localOffset, entry.localOffset + 30)
		.bytes();
	const hv = view(header);
	if (header.length < 30 || hv.getUint32(0, true) !== LOCAL)
		throw new ZipError('import.unreadable', 'bad local header');
	const dataStart =
		entry.localOffset + 30 + hv.getUint16(26, true) + hv.getUint16(28, true);
	const dataEnd = dataStart + entry.compressedSize;
	if (dataEnd > dataLimit)
		throw new ZipError('import.unreadable', 'entry past the directory');
	if (entry.method === 0 && entry.compressedSize !== entry.uncompressedSize)
		throw new ZipError('import.unreadable', 'size mismatch');
	if (entry.method !== 0 && entry.method !== 8)
		throw new ZipError('import.unreadable', 'unsupported compression');

	const raw = Readable.fromWeb(
		file.slice(dataStart, dataEnd).stream() as unknown as Parameters<
			typeof Readable.fromWeb
		>[0],
	);
	const output: AsyncIterable<Uint8Array> =
		entry.method === 0 ? raw : inflated(raw);
	let total = 0;
	let crc = 0;
	try {
		for await (const chunk of output) {
			total += chunk.length;
			if (total > entry.uncompressedSize)
				throw new ZipError('import.too-large', 'entry larger than declared');
			crc = crc32(chunk, crc);
			yield chunk;
		}
	} catch (error) {
		if (error instanceof ZipError) throw error;
		throw new ZipError('import.unreadable', 'corrupt entry');
	} finally {
		raw.destroy();
	}
	if (total !== entry.uncompressedSize)
		throw new ZipError('import.unreadable', 'size mismatch');
	if (crc >>> 0 !== entry.crc32)
		throw new ZipError('import.unreadable', 'checksum mismatch');
}

function inflated(source: Readable): AsyncIterable<Uint8Array> {
	const inflate = createInflateRaw();
	pipeline(source, inflate).catch(() => {
		// The consumer's iteration reports it (the inflate stream is destroyed with the error).
	});
	return inflate;
}

/** The first `length` bytes of an entry (fewer when it is shorter). */
export async function entryPrefix(
	file: Blob,
	entry: ZipEntry,
	dataLimit: number,
	length: number,
): Promise<Uint8Array> {
	const parts: Uint8Array[] = [];
	let have = 0;
	for await (const chunk of entryBytes(file, entry, dataLimit)) {
		parts.push(chunk);
		have += chunk.length;
		if (have >= length) break;
	}
	const out = new Uint8Array(Math.min(have, length));
	let at = 0;
	for (const part of parts) {
		const take = Math.min(part.length, out.length - at);
		out.set(part.subarray(0, take), at);
		at += take;
		if (at >= out.length) break;
	}
	return out;
}
