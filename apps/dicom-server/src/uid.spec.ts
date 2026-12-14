import { describe, expect, it } from 'bun:test';
import { generateStudyUid, isUid, isUidRoot } from './uid';

describe('study UIDs', () => {
	it('generates UUID-derived UIDs by default, all different and valid', () => {
		const uids = new Set(Array.from({ length: 50 }, () => generateStudyUid()));
		expect(uids.size).toBe(50);
		for (const uid of uids) {
			expect(uid).toMatch(/^2\.25\.[1-9]\d*$/);
			expect(isUid(uid)).toBe(true);
		}
	});

	it('generates under a given root and stays within 64 characters', () => {
		const root = '1.2.826.0.1.3680043.10.1139.123456789';
		const uid = generateStudyUid(root);
		expect(uid.startsWith(`${root}.`)).toBe(true);
		expect(uid.length).toBeLessThanOrEqual(64);
		expect(isUid(uid)).toBe(true);
	});

	it('validates UIDs and roots', () => {
		expect(isUid('1.2.840')).toBe(true);
		expect(isUid('1.02')).toBe(false);
		expect(isUid('1..2')).toBe(false);
		expect(isUid('1.2.a')).toBe(false);
		expect(isUidRoot('1.2.3')).toBe(true);
		expect(isUidRoot(`1.${'2.'.repeat(30)}3`)).toBe(false);
	});
});
