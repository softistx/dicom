import { describe, expect, it } from 'bun:test';
import { type ArchiveLimits, parseArchive } from './archive';
import { memoryQuarantine } from './store';
import { dicomFile, type ZipFile, zip } from './testing';

const STUDY = '2.25.100';
const instance = (n: number, pixelBytes?: number) =>
	dicomFile({
		studyUid: STUDY,
		sopUid: `${STUDY}.${n}`,
		...(pixelBytes === undefined ? {} : { pixelBytes }),
	});

const limits: ArchiveLimits = {
	maxBytes: 1024 * 1024,
	maxFiles: 10,
	maxInstanceBytes: 4 * 1024,
};

async function parse(files: readonly ZipFile[], caps = limits) {
	const quarantine = memoryQuarantine();
	const file = new Blob([zip(files) as Uint8Array<ArrayBuffer>]);
	const parsed = parseArchive(file, 'imp-1', caps, quarantine);
	return { parsed, quarantine };
}

describe('parseArchive caps', () => {
	it('skips an instance over the per-instance cap and never stores it', async () => {
		const run = await parse([
			{ name: 'big', data: instance(1, 8 * 1024) },
			{ name: 'fine', data: instance(2) },
		]);
		const parsed = await run.parsed;
		expect(parsed.skipped.oversized).toBe(1);
		expect(parsed.instances).toHaveLength(1);
		expect(run.quarantine.objects.size).toBe(1);
	});

	it('refuses an entry that inflates past the size it declared', async () => {
		const run = await parse([
			{ name: 'bomb', data: instance(1, 2 * 1024), declaredSize: 200 },
		]);
		await expect(run.parsed).rejects.toMatchObject({
			code: 'import.too-large',
		});
		expect(run.quarantine.objects.size).toBe(0);
	});

	it('refuses an archive over the file count or the total size before reading it', async () => {
		const files = [1, 2, 3].map((n) => ({ name: `${n}`, data: instance(n) }));
		for (const caps of [
			{ ...limits, maxFiles: 2 },
			{ ...limits, maxBytes: 100 },
		]) {
			const run = await parse(files, caps);
			await expect(run.parsed).rejects.toMatchObject({
				code: 'import.too-large',
			});
			expect(run.quarantine.objects.size).toBe(0);
		}
	});
});

describe('parseArchive leftovers', () => {
	it('leaves no instance behind for a corrupt or a repeated entry', async () => {
		const run = await parse([
			{ name: 'crc', data: instance(1), badCrc: true },
			{ name: 'fine', data: instance(2) },
			{ name: 'again', data: instance(2) },
		]);
		const parsed = await run.parsed;
		expect(parsed.skipped).toMatchObject({ corrupt: 1, duplicate: 1 });
		expect(parsed.instances).toHaveLength(1);
		expect(run.quarantine.objects.size).toBe(1);
	});
});
