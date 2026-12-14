/**
 * Study instance UIDs under the instance's UID root. With the default root
 * `2.25` the UID is the UUID form of ISO/IEC 9834-8 (`2.25.<uuid as decimal>`),
 * which needs no registered root; an organisation's own root is used as given,
 * followed by a random number, and the whole stays within DICOM's 64 characters.
 */

export const DEFAULT_UID_ROOT = '2.25';

const UID = /^(0|[1-9]\d*)(\.(0|[1-9]\d*))*$/;

export const isUid = (value: string): boolean =>
	value.length <= 64 && UID.test(value);

/** A UID root is at most 40 characters, leaving room for the random suffix. */
export const isUidRoot = (value: string): boolean =>
	value.length <= 40 && UID.test(value);

export function generateStudyUid(root: string = DEFAULT_UID_ROOT): string {
	if (root === DEFAULT_UID_ROOT) {
		const hex = crypto.randomUUID().replaceAll('-', '');
		return `2.25.${BigInt(`0x${hex}`).toString()}`;
	}
	const bytes = crypto.getRandomValues(new Uint8Array(12));
	const random = BigInt(`0x${Buffer.from(bytes).toString('hex')}`).toString();
	return `${root}.${random}`.slice(0, 64).replace(/\.$/, '');
}

/**
 * A UID derived from an original one, stable for the same `seed` (an import
 * id): a retried commit gives every instance the same new UIDs, and the series
 * and instances of one study keep their relations.
 */
export function deriveUid(
	root: string,
	seed: string,
	kind: 'study' | 'series' | 'sop',
	original: string,
): string {
	const digest = new Bun.CryptoHasher('sha256')
		.update(`${seed}|${kind}|${original}`)
		.digest('hex')
		.slice(0, 24);
	const number = BigInt(`0x${digest}`).toString();
	return `${root}.${number}`.slice(0, 64).replace(/\.$/, '');
}
