import { describe, expect, test } from 'bun:test';
import {
	inDependencyOrder,
	type Pkg,
	presenceOnNpm,
	readPackages,
} from './publish';

const pkg = (name: string, deps: string[] = []): Pkg => ({
	name,
	version: '1.0.0',
	dir: `/x/${name}`,
	access: 'public',
	deps: new Set(deps),
});

const answer = (status: number, body?: unknown): typeof fetch =>
	(async () => new Response(JSON.stringify(body), { status })) as never;

describe('inDependencyOrder', () => {
	test('puts a dependency before its dependent', () => {
		const order = inDependencyOrder([pkg('b', ['a']), pkg('a')]);
		expect(order.map((p) => p.name)).toEqual(['a', 'b']);
	});
	test('refuses a cycle', () => {
		expect(() => inDependencyOrder([pkg('a', ['b']), pkg('b', ['a'])])).toThrow(
			'cycle',
		);
	});
});

describe('presenceOnNpm', () => {
	test('404 means never published', async () => {
		expect(await presenceOnNpm('@s/a', '1.0.0', undefined, answer(404))).toBe(
			'none',
		);
	});
	test('finds the exact version', async () => {
		const doc = { versions: { '1.0.0': {} } };
		expect(await presenceOnNpm('@s/a', '1.0.0', 't', answer(200, doc))).toBe(
			'version',
		);
		expect(await presenceOnNpm('@s/a', '1.0.1', 't', answer(200, doc))).toBe(
			'package',
		);
	});
	test('a 401 or a 5xx throws instead of guessing', async () => {
		await expect(
			presenceOnNpm('@s/a', '1.0.0', undefined, answer(401)),
		).rejects.toThrow('401');
		await expect(
			presenceOnNpm('@s/a', '1.0.0', undefined, answer(503)),
		).rejects.toThrow('503');
	});
});

describe('readPackages', () => {
	test('lists the two packages with their access, never the private app', async () => {
		const found = await readPackages();
		expect(found.map((p) => [p.name, p.access]).sort()).toEqual([
			['@softistx/dicom', 'public'],
			['@softistx/dicom-viewer', 'restricted'],
		]);
	});
});
