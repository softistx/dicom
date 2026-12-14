import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { chmod, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	compressArguments,
	createEncoder,
	EncodeError,
	type FrameGeometry,
	toPlanar,
} from './encoder';

const gray: FrameGeometry = {
	rows: 4,
	columns: 4,
	samplesPerPixel: 1,
	bitsAllocated: 8,
	bitsStored: 8,
	signed: false,
	planarConfiguration: 0,
};

let root: string;
let work: string;
const script = async (name: string, body: string) => {
	const path = join(root, name);
	await Bun.write(path, `#!/bin/sh\n${body}\n`);
	await chmod(path, 0o755);
	return path;
};
const options = (compressBin: string, extra = {}) => ({
	compressBin,
	concurrency: 2,
	timeoutMs: 5000,
	cpuSeconds: 0,
	memoryMb: 0,
	nice: 0,
	tmpDir: work,
	...extra,
});
// The fake encoder writes a codestream marker to the file after `-o`.
const OUT = 'while [ $# -gt 0 ]; do [ "$1" = "-o" ] && out="$2"; shift; done';

beforeAll(async () => {
	root = await mkdtemp(join(tmpdir(), 'htj2k-spec-'));
	work = join(root, 'work');
	await mkdir(work);
});
afterAll(() => rm(root, { recursive: true, force: true }));

describe('compressArguments', () => {
	it('builds one argument per value, with no shell syntax', () => {
		const args = compressArguments('/t/in.yuv', '/t/out.j2c', {
			...gray,
			rows: 512,
			columns: 256,
			samplesPerPixel: 3,
			bitsStored: 12,
			signed: true,
		});
		expect(args).toContain('{256,512}');
		expect(args.join(' ')).toContain('-num_decomps 5');
		expect(args.join(' ')).toContain('-bit_depth 12');
		expect(args.join(' ')).toContain('-signed true');
		expect(args.join(' ')).toContain('-reversible true');
		expect(args.join(' ')).toContain('-prog_order RPCL');
		expect(compressArguments('a', 'b', gray).join(' ')).toContain(
			'-num_decomps 2',
		);
	});
});

describe('toPlanar', () => {
	it('moves interleaved samples to planes, and leaves planes alone', () => {
		const rgb = { ...gray, rows: 1, columns: 2, samplesPerPixel: 3 };
		const out = toPlanar(new Uint8Array([1, 2, 3, 4, 5, 6]), rgb);
		expect([...out]).toEqual([1, 4, 2, 5, 3, 6]);
		const planar = new Uint8Array([1, 2, 3]);
		expect(toPlanar(planar, { ...rgb, planarConfiguration: 1 })).toBe(planar);
	});
});

describe('createEncoder', () => {
	it('returns the codestream and removes its temporary directory', async () => {
		const bin = await script('ok', `${OUT}\nprintf '\\377\\117abcd' > "$out"`);
		const stream = await createEncoder(options(bin)).encode(
			new Uint8Array(16),
			gray,
		);
		expect([...stream.slice(0, 2)]).toEqual([0xff, 0x4f]);
		expect(await readdir(work)).toEqual([]);
	});

	it('frees its slot when the temporary directory cannot be made', async () => {
		const bin = await script('ok2', `${OUT}\nprintf '\\377\\117abcd' > "$out"`);
		const broken = createEncoder({
			...options(bin),
			concurrency: 1,
			tmpDir: join(work, 'missing', 'dir'),
		});
		for (let i = 0; i < 2; i++)
			await expect(
				broken.encode(new Uint8Array(16), gray),
			).rejects.toBeDefined();
	});

	it('refuses pixels of the wrong length without running anything', async () => {
		const bin = await script('never', 'exit 1');
		await expect(
			createEncoder(options(bin)).encode(new Uint8Array(3), gray),
		).rejects.toMatchObject({ code: 'failed' });
	});

	it('reports a non-zero exit with the encoder text', async () => {
		const bin = await script('bad', 'echo broken >&2; exit 3');
		const error = await createEncoder(options(bin))
			.encode(new Uint8Array(16), gray)
			.catch((e) => e);
		expect(error).toBeInstanceOf(EncodeError);
		expect(error.code).toBe('failed');
		expect(error.message).toContain('broken');
		expect(await readdir(work)).toEqual([]);
	});

	it('rejects output that is no codestream', async () => {
		const bin = await script('junk', `${OUT}\necho junk > "$out"`);
		await expect(
			createEncoder(options(bin)).encode(new Uint8Array(16), gray),
		).rejects.toMatchObject({ code: 'failed' });
	});

	it('kills an encoder that outlives its timeout', async () => {
		const bin = await script('slow', 'sleep 30');
		const started = Date.now();
		await expect(
			createEncoder(options(bin, { timeoutMs: 300 })).encode(
				new Uint8Array(16),
				gray,
			),
		).rejects.toMatchObject({ code: 'timeout' });
		expect(Date.now() - started).toBeLessThan(5000);
		expect(await readdir(work)).toEqual([]);
	});

	it('stops at its abort signal', async () => {
		const bin = await script('slow2', 'sleep 30');
		const controller = new AbortController();
		const run = createEncoder(options(bin)).encode(new Uint8Array(16), gray, {
			signal: controller.signal,
		});
		setTimeout(() => controller.abort(), 200);
		await expect(run).rejects.toMatchObject({ code: 'aborted' });
	});

	it('runs at most `concurrency` encoders at once', async () => {
		const log = join(root, 'concurrency.log');
		const bin = await script(
			'count',
			`${OUT}\necho start >> ${log}; sleep 0.4; echo end >> ${log}; printf '\\377\\117abcd' > "$out"`,
		);
		const encoder = createEncoder(options(bin, { concurrency: 2 }));
		await Promise.all(
			Array.from({ length: 5 }, () => encoder.encode(new Uint8Array(16), gray)),
		);
		let running = 0;
		let peak = 0;
		for (const line of (await Bun.file(log).text()).trim().split('\n')) {
			running += line === 'start' ? 1 : -1;
			peak = Math.max(peak, running);
		}
		expect(peak).toBe(2);
	});

	it('applies the cpu limit to the encoder it runs', async () => {
		const bin = await script(
			'limits',
			`${OUT}\nulimit -t > "${join(root, 'cpu.txt')}"; printf '\\377\\117abcd' > "$out"`,
		);
		await createEncoder(options(bin, { cpuSeconds: 77 })).encode(
			new Uint8Array(16),
			gray,
		);
		expect((await Bun.file(join(root, 'cpu.txt')).text()).trim()).toBe('77');
	});
});
