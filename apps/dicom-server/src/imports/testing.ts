import { crc32, deflateRawSync } from 'node:zlib';

/**
 * Builders for the specs and the e2e: a synthetic DICOM Part 10 file and a ZIP
 * archive around it. Everything here is made up; no real patient data exists
 * in this repository.
 */

const ascii = (text: string) => new TextEncoder().encode(text);

function pad(value: Uint8Array, filler: number): Uint8Array {
	if (value.length % 2 === 0) return value;
	const out = new Uint8Array(value.length + 1);
	out.set(value);
	out[value.length] = filler;
	return out;
}

/** One explicit-VR little-endian element with a short length field. */
export function element(
	group: number,
	tag: number,
	vr: string,
	value: string | Uint8Array,
): Uint8Array {
	const raw = typeof value === 'string' ? ascii(value) : value;
	const body = pad(raw, vr === 'UI' ? 0 : 0x20);
	const out = new Uint8Array(8 + body.length);
	const view = new DataView(out.buffer);
	view.setUint16(0, group, true);
	view.setUint16(2, tag, true);
	out.set(ascii(vr), 4);
	view.setUint16(6, body.length, true);
	out.set(body, 8);
	return out;
}

/** An element whose VR takes the long form (OB, OW, UN, UT, SQ). */
export function longElement(
	group: number,
	tag: number,
	vr: string,
	body: Uint8Array,
): Uint8Array {
	const out = new Uint8Array(12 + body.length);
	const view = new DataView(out.buffer);
	view.setUint16(0, group, true);
	view.setUint16(2, tag, true);
	out.set(ascii(vr), 4);
	view.setUint32(8, body.length, true);
	out.set(body, 12);
	return out;
}

const concat = (parts: Uint8Array[]) => {
	const out = new Uint8Array(parts.reduce((sum, one) => sum + one.length, 0));
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.length;
	}
	return out;
};

export interface SyntheticInstance {
	readonly studyUid: string;
	readonly seriesUid?: string;
	readonly sopUid: string;
	readonly patientId?: string;
	readonly patientName?: string;
	readonly modality?: string;
	readonly studyDate?: string;
	readonly description?: string;
	readonly mediaStorage?: string;
	/** Bytes of pixel data to append (a larger file for the size caps). */
	readonly pixelBytes?: number;
	readonly transferSyntax?: string;
}

export const CT_STORAGE = '1.2.840.10008.5.1.4.1.1.2';
export const DICOMDIR_STORAGE = '1.2.840.10008.1.3.10';

/** A small explicit-VR little-endian instance: preamble, `DICM`, file meta, dataset. */
export function dicomFile(options: SyntheticInstance): Uint8Array {
	const storage = options.mediaStorage ?? CT_STORAGE;
	const syntax = options.transferSyntax ?? '1.2.840.10008.1.2.1';
	const meta = concat([
		element(0x0002, 0x0002, 'UI', storage),
		element(0x0002, 0x0003, 'UI', options.sopUid),
		element(0x0002, 0x0010, 'UI', syntax),
	]);
	const length = new Uint8Array(12);
	const lengthView = new DataView(length.buffer);
	lengthView.setUint16(0, 0x0002, true);
	lengthView.setUint16(2, 0x0000, true);
	length.set(ascii('UL'), 4);
	lengthView.setUint16(6, 4, true);
	lengthView.setUint32(8, meta.length, true);
	const dataset = concat([
		element(0x0008, 0x0016, 'UI', storage),
		element(0x0008, 0x0018, 'UI', options.sopUid),
		element(0x0008, 0x0020, 'DA', options.studyDate ?? '20260101'),
		element(0x0008, 0x0060, 'CS', options.modality ?? 'CT'),
		element(0x0008, 0x1030, 'LO', options.description ?? 'CHEST'),
		element(0x0010, 0x0010, 'PN', options.patientName ?? 'DOE^JANE'),
		element(0x0010, 0x0020, 'LO', options.patientId ?? 'ORIG-1'),
		element(0x0010, 0x0030, 'DA', '19800203'),
		element(0x0010, 0x0040, 'CS', 'F'),
		element(0x0020, 0x000d, 'UI', options.studyUid),
		element(0x0020, 0x000e, 'UI', options.seriesUid ?? `${options.studyUid}.1`),
		longElement(
			0x7fe0,
			0x0010,
			'OW',
			new Uint8Array(options.pixelBytes ?? 16).fill(7),
		),
	]);
	return concat([new Uint8Array(128), ascii('DICM'), length, meta, dataset]);
}

export interface ZipFile {
	readonly name: string;
	readonly data: Uint8Array;
	/** 0 stores, 8 deflates (the default). */
	readonly method?: 0 | 8;
	readonly symlink?: boolean;
	readonly encrypted?: boolean;
	/** Declared uncompressed size, when it should lie. */
	readonly declaredSize?: number;
	readonly badCrc?: boolean;
}

/** A ZIP archive: local entries, then the central directory and its end record. */
export function zip(files: readonly ZipFile[]): Uint8Array {
	const locals: Uint8Array[] = [];
	const centrals: Uint8Array[] = [];
	let offset = 0;
	for (const file of files) {
		const method = file.method ?? 8;
		const stored = method === 0 ? file.data : deflateRawSync(file.data);
		const name = ascii(file.name);
		const crc = (crc32(file.data) ^ (file.badCrc ? 1 : 0)) >>> 0;
		const flags = file.encrypted ? 1 : 0;
		const declared = file.declaredSize ?? file.data.length;
		const local = new Uint8Array(30 + name.length + stored.length);
		const lv = new DataView(local.buffer);
		lv.setUint32(0, 0x04034b50, true);
		lv.setUint16(4, 20, true);
		lv.setUint16(6, flags, true);
		lv.setUint16(8, method, true);
		lv.setUint32(14, crc, true);
		lv.setUint32(18, stored.length, true);
		lv.setUint32(22, declared, true);
		lv.setUint16(26, name.length, true);
		local.set(name, 30);
		local.set(stored, 30 + name.length);
		const central = new Uint8Array(46 + name.length);
		const cv = new DataView(central.buffer);
		cv.setUint32(0, 0x02014b50, true);
		cv.setUint16(4, (3 << 8) | 20, true);
		cv.setUint16(6, 20, true);
		cv.setUint16(8, flags, true);
		cv.setUint16(10, method, true);
		cv.setUint32(16, crc, true);
		cv.setUint32(20, stored.length, true);
		cv.setUint32(24, declared, true);
		cv.setUint16(28, name.length, true);
		const mode = file.symlink
			? 0o120777
			: name.at(-1) === 47
				? 0o40755
				: 0o100644;
		cv.setUint32(38, (mode << 16) >>> 0, true);
		cv.setUint32(42, offset, true);
		central.set(name, 46);
		locals.push(local);
		centrals.push(central);
		offset += local.length;
	}
	const directory = concat(centrals);
	const end = new Uint8Array(22);
	const ev = new DataView(end.buffer);
	ev.setUint32(0, 0x06054b50, true);
	ev.setUint16(8, files.length, true);
	ev.setUint16(10, files.length, true);
	ev.setUint32(12, directory.length, true);
	ev.setUint32(16, offset, true);
	return concat([...locals, directory, end]);
}
