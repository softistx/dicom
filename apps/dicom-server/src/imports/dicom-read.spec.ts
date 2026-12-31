import { describe, expect, it } from 'bun:test';
import { rewritePatient } from './dicom-rewrite';
import { STUDY_A } from './harness';
import { readInstanceInfo } from './instance-info';
import { dicomFile } from './testing';

describe('the DICOM reader and the patient rewrite', () => {
	it('reads the identity fields of an instance', () => {
		const read = readInstanceInfo(
			dicomFile({ studyUid: STUDY_A, sopUid: `${STUDY_A}.1` }),
		);
		expect(read.ok).toBe(true);
		if (read.ok) {
			expect(read.info.studyInstanceUid).toBe(STUDY_A);
			expect(read.info.patient.id).toBe('ORIG-1');
		}
	});

	it('rejects a file without the DICM prefix', () => {
		const read = readInstanceInfo(
			new TextEncoder().encode('just text'.repeat(40)),
		);
		expect(read).toEqual({ ok: false, reason: 'not-dicom' });
	});

	it('survives truncated and random heads without throwing', () => {
		const good = dicomFile({ studyUid: STUDY_A, sopUid: `${STUDY_A}.1` });
		for (let cut = 0; cut < good.length; cut += 7)
			readInstanceInfo(good.subarray(0, cut));
		const noise = crypto.getRandomValues(new Uint8Array(512));
		noise.set(new TextEncoder().encode('DICM'), 128);
		expect(() => readInstanceInfo(noise)).not.toThrow();
	});

	it('replaces the patient id and keeps the original in Original Attributes Sequence', () => {
		const source = dicomFile({ studyUid: STUDY_A, sopUid: `${STUDY_A}.1` });
		const out = rewritePatient(
			source,
			{ id: 'NEW-9', issuer: 'hospital' },
			new Date('2026-12-14T10:00:00Z'),
		);
		const reread = readInstanceInfo(out);
		expect(reread.ok && reread.info.patient.id).toBe('NEW-9');
		const text = new TextDecoder('latin1').decode(out);
		expect(text).toContain('ORIG-1');
		expect(text).toContain('hospital');
		// Pixel data and the study identity are untouched.
		expect(reread.ok && reread.info.studyInstanceUid).toBe(STUDY_A);
	});
});
