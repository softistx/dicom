import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeSpool, spool } from './spool';

let root: string;
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), 'spool-spec-'));
});
afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

const body = (...chunks: number[]) =>
	new ReadableStream<Uint8Array>({
		start(controller) {
			for (const size of chunks)
				controller.enqueue(new Uint8Array(size).fill(1));
			controller.close();
		},
	});
const never = () => new AbortController().signal;
const mode = async (path: string) => (await stat(path)).mode & 0o777;

describe('spool', () => {
	it('writes the upload to a file only this process reads and returns its size', async () => {
		const path = join(root, 'uploads', 'imp-1.zip');
		expect(await spool(body(10, 20), path, 30, never())).toBe(30);
		expect(await Bun.file(path).bytes()).toHaveLength(30);
		expect(await mode(path)).toBe(0o600);
		expect(await mode(join(root, 'uploads'))).toBe(0o700);
	});

	it('stops with import.too-large the moment the cap is passed', async () => {
		const path = join(root, 'imp-1.zip');
		await expect(spool(body(10, 21), path, 30, never())).rejects.toMatchObject({
			code: 'import.too-large',
		});
		// What was written stays under the cap; the caller removes it.
		expect(Bun.file(path).size).toBeLessThanOrEqual(30);
		await removeSpool(path);
		expect(await Bun.file(path).exists()).toBe(false);
	});

	it('refuses to write over an existing file', async () => {
		const path = join(root, 'imp-1.zip');
		await spool(body(4), path, 10, never());
		await expect(spool(body(6), path, 10, never())).rejects.toMatchObject({
			code: 'EEXIST',
		});
		expect(Bun.file(path).size).toBe(4);
	});

	it('gives up when the signal aborts', async () => {
		const controller = new AbortController();
		const stalled = new ReadableStream<Uint8Array>({ pull: () => undefined });
		const pending = spool(
			stalled,
			join(root, 'imp-1.zip'),
			10,
			controller.signal,
		);
		controller.abort();
		await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
	});

	it('removes a file that is not there without failing', async () => {
		expect(await removeSpool(join(root, 'absent.zip'))).toBeUndefined();
	});
});
