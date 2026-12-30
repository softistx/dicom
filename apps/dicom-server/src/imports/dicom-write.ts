export const tagOf = (group: number, element: number) =>
	((group << 16) | element) >>> 0;

const encoder = new TextEncoder();

function u16(n: number): number[] {
	return [n & 0xff, (n >> 8) & 0xff];
}
export function u32(n: number): number[] {
	return [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
}
const tagBytes = (tag: number) => [...u16(tag >>> 16), ...u16(tag & 0xffff)];

/** Pads to an even length: a space, or a NUL for a UID. */
function pad(value: string, filler = 0x20): Uint8Array {
	const bytes = encoder.encode(value);
	if (bytes.length % 2 === 0) return bytes;
	const padded = new Uint8Array(bytes.length + 1);
	padded.set(bytes);
	padded[bytes.length] = filler;
	return padded;
}

export function concat(parts: readonly Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.length;
	}
	return out;
}

/** A text element (`LO`, `CS`, `DT`) in the dataset's own syntax. */
export function textElement(
	tag: number,
	vr: string,
	value: string,
	implicit: boolean,
): Uint8Array {
	const body = pad(value, vr === 'UI' ? 0 : 0x20);
	return implicit
		? concat([Uint8Array.from([...tagBytes(tag), ...u32(body.length)]), body])
		: concat([
				Uint8Array.from([
					...tagBytes(tag),
					vr.charCodeAt(0),
					vr.charCodeAt(1),
					...u16(body.length),
				]),
				body,
			]);
}

export const itemOf = (content: Uint8Array): Uint8Array =>
	concat([
		Uint8Array.from([...u16(0xfffe), ...u16(0xe000), ...u32(content.length)]),
		content,
	]);

/** The header of an `SQ` of a given value length. */
export function sequenceHeader(
	tag: number,
	length: number,
	implicit: boolean,
): Uint8Array {
	return implicit
		? Uint8Array.from([...tagBytes(tag), ...u32(length)])
		: Uint8Array.from([...tagBytes(tag), 0x53, 0x51, 0, 0, ...u32(length)]);
}
