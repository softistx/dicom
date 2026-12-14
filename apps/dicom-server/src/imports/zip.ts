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

export type ZipCode = 'import.too-large' | 'import.unreadable';

export class ZipError extends Error {
	readonly code: ZipCode;
	constructor(code: ZipCode, message: string) {
		super(message);
		this.name = 'ZipError';
		this.code = code;
	}
}

export interface ZipLimits {
	/** The most uncompressed bytes the archive may hold. */
	readonly maxBytes: number;
	/** The most entries the archive may list. */
	readonly maxFiles: number;
}

export interface ZipEntry {
	readonly name: string;
	readonly kind: 'file' | 'directory' | 'symlink';
	readonly method: number;
	readonly encrypted: boolean;
	readonly crc32: number;
	readonly compressedSize: number;
	readonly uncompressedSize: number;
	readonly localOffset: number;
}

export interface ZipDirectory {
	readonly entries: readonly ZipEntry[];
	/** Entry data ends before the central directory starts. */
	readonly dataLimit: number;
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const MAX_DIRECTORY_BYTES = 128 * 1024 * 1024;

const view = (bytes: Uint8Array) =>
	new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** Names that could climb out of, or point outside, a directory. */
export function isUnsafeName(name: string): boolean {
	if (name === '' || name.includes('\0') || name.includes('\\')) return true;
	if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return true;
	return name.split('/').some((part) => part === '..');
}

export async function readZipDirectory(
	file: Blob,
	limits: ZipLimits,
): Promise<ZipDirectory> {
	const size = file.size;
	if (size < 22) throw new ZipError('import.unreadable', 'not a zip archive');
	const tailStart = Math.max(0, size - (22 + 0xffff));
	const tail = await file.slice(tailStart, size).bytes();
	const tailView = view(tail);
	let eocd = -1;
	for (let at = tail.length - 22; at >= 0; at--) {
		if (
			tailView.getUint32(at, true) === EOCD &&
			at + 22 + tailView.getUint16(at + 20, true) === tail.length
		) {
			eocd = at;
			break;
		}
	}
	if (eocd < 0) throw new ZipError('import.unreadable', 'not a zip archive');
	const disk = tailView.getUint16(eocd + 4, true);
	const cdDisk = tailView.getUint16(eocd + 6, true);
	const onDisk = tailView.getUint16(eocd + 8, true);
	const total = tailView.getUint16(eocd + 10, true);
	const cdSize = tailView.getUint32(eocd + 12, true);
	const cdOffset = tailView.getUint32(eocd + 16, true);
	if (disk !== 0 || cdDisk !== 0 || onDisk !== total)
		throw new ZipError('import.unreadable', 'multi-disk archive');
	if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff)
		throw new ZipError('import.unreadable', 'zip64 archive');
	if (total > limits.maxFiles)
		throw new ZipError('import.too-large', 'too many entries');
	if (cdSize > MAX_DIRECTORY_BYTES)
		throw new ZipError('import.too-large', 'directory too large');
	if (cdOffset + cdSize > size || cdOffset + cdSize > tailStart + eocd)
		throw new ZipError('import.unreadable', 'bad directory');

	const directory = await file.slice(cdOffset, cdOffset + cdSize).bytes();
	const dv = view(directory);
	const entries: ZipEntry[] = [];
	const decoder = new TextDecoder('utf-8');
	let at = 0;
	let declared = 0;
	for (let n = 0; n < total; n++) {
		if (at + 46 > directory.length || dv.getUint32(at, true) !== CENTRAL)
			throw new ZipError('import.unreadable', 'bad directory entry');
		const madeBy = dv.getUint16(at + 4, true);
		const flags = dv.getUint16(at + 8, true);
		const method = dv.getUint16(at + 10, true);
		const crc = dv.getUint32(at + 16, true);
		const compressedSize = dv.getUint32(at + 20, true);
		const uncompressedSize = dv.getUint32(at + 24, true);
		const nameLength = dv.getUint16(at + 28, true);
		const extraLength = dv.getUint16(at + 30, true);
		const commentLength = dv.getUint16(at + 32, true);
		const externalAttributes = dv.getUint32(at + 38, true);
		const localOffset = dv.getUint32(at + 42, true);
		const next = at + 46 + nameLength + extraLength + commentLength;
		if (next > directory.length)
			throw new ZipError('import.unreadable', 'bad directory entry');
		if (
			compressedSize === 0xffffffff ||
			uncompressedSize === 0xffffffff ||
			localOffset === 0xffffffff
		)
			throw new ZipError('import.unreadable', 'zip64 entry');
		const name = decoder.decode(
			directory.subarray(at + 46, at + 46 + nameLength),
		);
		const unixMode =
			madeBy >> 8 === 3 ? (externalAttributes >>> 16) & 0xf000 : 0;
		const kind =
			unixMode === 0xa000
				? 'symlink'
				: name.endsWith('/') || unixMode === 0x4000
					? 'directory'
					: 'file';
		if (kind === 'file') declared += uncompressedSize;
		if (declared > limits.maxBytes)
			throw new ZipError('import.too-large', 'archive too large once unpacked');
		entries.push({
			name,
			kind,
			method,
			encrypted: (flags & 0x1) !== 0 || (flags & 0x40) !== 0,
			crc32: crc,
			compressedSize,
			uncompressedSize,
			localOffset,
		});
		at = next;
	}
	return { entries, dataLimit: cdOffset };
}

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
