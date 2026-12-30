import { describe, expect, it } from 'bun:test';
import { keyImageOf } from './key-image';

const reference = {
	studyInstanceUid: '1.2.840.1',
	seriesInstanceUid: '1.2.840.1.2',
	sopInstanceUid: '1.2.840.1.2.3',
	frame: 4,
};
const image = new Blob([new Uint8Array(1)], { type: 'image/png' });

describe('keyImageOf', () => {
	it('carries the references, the window and the image', () => {
		expect(keyImageOf(reference, { center: 40, width: 400 }, image)).toEqual({
			...reference,
			windowCenter: 40,
			windowWidth: 400,
			image,
		});
	});

	it('keeps a window centred on 0', () => {
		expect(keyImageOf(reference, { center: 0, width: 1 }, image)).toMatchObject(
			{ windowCenter: 0, windowWidth: 1 },
		);
	});

	it('omits the window when the viewport had none', () => {
		for (const none of [null, undefined]) {
			const keyImage = keyImageOf(reference, none, image);
			expect('windowCenter' in keyImage).toBe(false);
			expect('windowWidth' in keyImage).toBe(false);
		}
	});
});
