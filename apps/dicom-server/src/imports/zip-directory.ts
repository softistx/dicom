/** The central directory of a ZIP file: what it lists, checked against the caps (see zip.ts). */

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
const MAX_DIRECTORY_BYTES = 128 * 1024 * 1024;

export const view = (bytes: Uint8Array) =>
	new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** Names that could climb out of, or point outside, a directory. */
export function isUnsafeName(name: string): boolean {
	if (name === '' || name.includes('\0') || name.includes('\\')) return true;
	if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return true;
	return name.split('/').some((part) => part === '..');
}

interface DirectoryLocation {
	readonly total: number;
	readonly cdSize: number;
	readonly cdOffset: number;
}

/** Where the central directory is, from the end record, checked against the caps. */
async function locateDirectory(
	file: Blob,
	limits: ZipLimits,
): Promise<DirectoryLocation> {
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
	return { total, cdSize, cdOffset };
}

/** The central directory entry at `at`, and where the next one starts. */
function readEntry(
	directory: Uint8Array,
	at: number,
	decoder: TextDecoder,
): { entry: ZipEntry; next: number } {
	const dv = view(directory);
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
	const unixMode = madeBy >> 8 === 3 ? (externalAttributes >>> 16) & 0xf000 : 0;
	const kind =
		unixMode === 0xa000
			? 'symlink'
			: name.endsWith('/') || unixMode === 0x4000
				? 'directory'
				: 'file';
	const entry: ZipEntry = {
		name,
		kind,
		method,
		encrypted: (flags & 0x1) !== 0 || (flags & 0x40) !== 0,
		crc32: crc,
		compressedSize,
		uncompressedSize,
		localOffset,
	};
	return { entry, next };
}

export async function readZipDirectory(
	file: Blob,
	limits: ZipLimits,
): Promise<ZipDirectory> {
	const { total, cdSize, cdOffset } = await locateDirectory(file, limits);
	const directory = await file.slice(cdOffset, cdOffset + cdSize).bytes();
	const entries: ZipEntry[] = [];
	const decoder = new TextDecoder('utf-8');
	let at = 0;
	let declared = 0;
	for (let n = 0; n < total; n++) {
		const { entry, next } = readEntry(directory, at, decoder);
		if (entry.kind === 'file') declared += entry.uncompressedSize;
		if (declared > limits.maxBytes)
			throw new ZipError('import.too-large', 'archive too large once unpacked');
		entries.push(entry);
		at = next;
	}
	return { entries, dataLimit: cdOffset };
}
