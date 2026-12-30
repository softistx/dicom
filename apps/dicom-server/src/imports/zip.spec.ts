import { describe, expect, it } from 'bun:test';
import { parseArchive } from './archive';
import { twoStudies } from './harness';
import { memoryQuarantine } from './store';
import { zip } from './testing';
import { entryBytes, isUnsafeName, readZipDirectory, ZipError } from './zip';

describe('the zip reader', () => {
	const file = (bytes: Uint8Array) => new Blob([bytes as BlobPart]);
	const limits = { maxBytes: 1024 * 1024, maxFiles: 10 };

	it('flags unsafe names', () => {
		for (const name of ['../a', 'a/../../b', '/a', 'C:/a', 'a\\b', 'a\0b', ''])
			expect(isUnsafeName(name)).toBe(true);
		for (const name of ['a', 'DICOM/IM0001', 'a/b/c.dcm', '..a'])
			expect(isUnsafeName(name)).toBe(false);
	});

	it('refuses what is not a zip, and zip64 or multi-disk markers', async () => {
		await expect(
			readZipDirectory(file(new Uint8Array(10)), limits),
		).rejects.toBeInstanceOf(ZipError);
		await expect(
			readZipDirectory(file(new TextEncoder().encode('x'.repeat(500))), limits),
		).rejects.toMatchObject({ code: 'import.unreadable' });
		const bytes = zip([{ name: 'a', data: new Uint8Array(4) }]);
		const view = new DataView(bytes.buffer);
		view.setUint16(bytes.length - 12, 0xffff, true); // total entries: the zip64 marker
		view.setUint16(bytes.length - 14, 0xffff, true);
		await expect(readZipDirectory(file(bytes), limits)).rejects.toMatchObject({
			code: 'import.unreadable',
		});
	});

	it('refuses more entries than allowed and more declared bytes than allowed', async () => {
		const many = zip(
			Array.from({ length: 3 }, (_, n) => ({
				name: `f${n}`,
				data: new Uint8Array(4),
			})),
		);
		await expect(
			readZipDirectory(file(many), { ...limits, maxFiles: 2 }),
		).rejects.toMatchObject({
			code: 'import.too-large',
		});
		const big = zip([{ name: 'a', data: new Uint8Array(100) }]);
		await expect(
			readZipDirectory(file(big), { ...limits, maxBytes: 50 }),
		).rejects.toMatchObject({
			code: 'import.too-large',
		});
	});

	it('inflates an entry and verifies its size and checksum', async () => {
		const data = new TextEncoder().encode('abc'.repeat(100));
		for (const method of [0, 8] as const) {
			const bytes = file(zip([{ name: 'a', data, method }]));
			const directory = await readZipDirectory(bytes, limits);
			const entry = directory.entries[0] as (typeof directory.entries)[number];
			const parts: Uint8Array[] = [];
			for await (const chunk of entryBytes(bytes, entry, directory.dataLimit))
				parts.push(chunk);
			expect(Buffer.concat(parts).equals(Buffer.from(data))).toBe(true);
		}
		const bad = file(zip([{ name: 'a', data, badCrc: true }]));
		const directory = await readZipDirectory(bad, limits);
		await expect(
			(async () => {
				for await (const _ of entryBytes(
					bad,
					directory.entries[0] as (typeof directory.entries)[number],
					directory.dataLimit,
				));
			})(),
		).rejects.toMatchObject({ code: 'import.unreadable' });
	});

	it('parseArchive stores only instances and names the studies', async () => {
		const quarantine = memoryQuarantine();
		const parsed = await parseArchive(
			file(twoStudies()),
			'imp-1',
			{ maxBytes: 1024 * 1024, maxFiles: 10, maxInstanceBytes: 1024 * 1024 },
			quarantine,
		);
		expect(parsed.instances).toHaveLength(3);
		expect(parsed.skipped.notDicom).toBe(1);
		expect(quarantine.objects.size).toBe(3);
	});
});
