import { describe, expect, it } from 'bun:test';
import { OPENJPH_VERSION } from './encoder';

describe('the pinned encoder', () => {
	it('is the version the dicom-server image builds', async () => {
		const dockerfile = await Bun.file(
			new URL('../../Dockerfile', import.meta.url),
		).text();
		expect(dockerfile).toContain(`ARG OPENJPH_VERSION=${OPENJPH_VERSION}`);
		expect(dockerfile).toMatch(/ARG OPENJPH_SHA256=[0-9a-f]{64}/);
	});
});
