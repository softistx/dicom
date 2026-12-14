import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sweepWorklistTemporaries } from './worklist';

let directory = '';
afterEach(async () => {
	if (directory) await rm(directory, { recursive: true, force: true });
});

describe('sweepWorklistTemporaries', () => {
	it('removes the .tmp leftovers and keeps the entries', async () => {
		directory = await mkdtemp(join(tmpdir(), 'wl-'));
		for (const name of ['.a.wl.tmp', '.a.json.tmp', 'a.wl', 'a.json']) {
			await writeFile(join(directory, name), 'x');
		}
		expect(await sweepWorklistTemporaries(directory)).toBe(2);
		expect((await readdir(directory)).sort()).toEqual(['a.json', 'a.wl']);
	});

	it('accepts a missing folder', async () => {
		directory = await mkdtemp(join(tmpdir(), 'wl-'));
		expect(await sweepWorklistTemporaries(join(directory, 'none'))).toBe(0);
	});
});
