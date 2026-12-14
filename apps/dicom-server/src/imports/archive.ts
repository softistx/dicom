import { readInstanceInfo } from './dicom-read';
import {
	entryBytes,
	entryPrefix,
	isUnsafeName,
	readZipDirectory,
	ZipError,
} from './zip';

/**
 * Reads an uploaded archive into quarantine (docs/contract.md, "CD and zip
 * import"): every entry that is a DICOM instance goes to storage under a name
 * the server chose, and the studies found are summarised. Nothing else is kept.
 *
 * - Names in the archive decide nothing: they are only inspected (to count the
 *   unsafe ones) and never used as a path or a storage key.
 * - A file is taken for an instance only when it has the `DICM` prefix and
 *   names its study, series and instance. A DICOMDIR is skipped (the files it
 *   lists are the instances); other files are skipped and counted by reason.
 * - Caps are enforced as bytes stream: see `zip.ts`.
 */

export interface ArchiveLimits {
	readonly maxBytes: number;
	readonly maxFiles: number;
	/** The largest single instance taken (one is held in memory at commit). */
	readonly maxInstanceBytes: number;
}

/** Where instances wait: object storage in production, a map in a spec. */
export interface Quarantine {
	put(
		importId: string,
		name: string,
		body: AsyncIterable<Uint8Array>,
		size: number,
	): Promise<string>;
	bytes(key: string): Promise<Uint8Array | undefined>;
	putText(importId: string, name: string, text: string): Promise<void>;
	text(importId: string, name: string): Promise<string | undefined>;
	/** Removes everything held for the import. */
	purge(importId: string): Promise<void>;
	/** The import ids with something in quarantine, with the newest write time of each. */
	list(): Promise<ReadonlyMap<string, number>>;
}

export interface ManifestInstance {
	readonly key: string;
	readonly size: number;
	readonly studyInstanceUid: string;
	readonly seriesInstanceUid: string;
	readonly sopInstanceUid: string;
}

export interface StudySummary {
	readonly studyInstanceUid: string;
	readonly dicomPatient: {
		readonly id: string | null;
		readonly name: string | null;
		readonly birthDate: string | null;
		readonly sex: string | null;
	};
	readonly studyDate: string | null;
	readonly modalities: readonly string[];
	readonly description: string | null;
	readonly instanceCount: number;
}

export interface SkipCounts {
	/** No `DICM` prefix, or not a readable instance. */
	readonly notDicom: number;
	readonly dicomdir: number;
	/** A transfer syntax the import does not read (big endian, deflated). */
	readonly unsupported: number;
	/** A name that is a path trick (`..`, absolute, drive, backslash, NUL). */
	readonly unsafeName: number;
	readonly symlink: number;
	readonly encrypted: number;
	readonly oversized: number;
	readonly duplicate: number;
	/** A bad checksum or inflate error inside one entry. */
	readonly corrupt: number;
}

export interface ImportIssue {
	readonly code: string;
	readonly message: string;
	readonly studyInstanceUid?: string;
}

export interface ParsedArchive {
	readonly instances: readonly ManifestInstance[];
	readonly studies: readonly StudySummary[];
	readonly skipped: SkipCounts;
	readonly errors: readonly ImportIssue[];
}

/** How much of an entry is read to name it: the file meta and the patient and study tags come first. */
const HEAD_BYTES = 4 * 1024 * 1024;

const EMPTY_SKIPS: SkipCounts = {
	notDicom: 0,
	dicomdir: 0,
	unsupported: 0,
	unsafeName: 0,
	symlink: 0,
	encrypted: 0,
	oversized: 0,
	duplicate: 0,
	corrupt: 0,
};

interface StudyDraft {
	studyInstanceUid: string;
	dicomPatient: StudySummary['dicomPatient'];
	studyDate: string | null;
	modalities: Set<string>;
	description: string | null;
	instanceCount: number;
	patientIds: Set<string | null>;
}

export async function parseArchive(
	file: Blob,
	importId: string,
	limits: ArchiveLimits,
	quarantine: Quarantine,
): Promise<ParsedArchive> {
	const directory = await readZipDirectory(file, limits);
	const skipped = { ...EMPTY_SKIPS } as {
		-readonly [K in keyof SkipCounts]: number;
	};
	const instances: ManifestInstance[] = [];
	const studies = new Map<string, StudyDraft>();
	const seen = new Set<string>();
	let counter = 0;

	for (const entry of directory.entries) {
		if (entry.kind === 'directory') continue;
		if (entry.kind === 'symlink') {
			skipped.symlink += 1;
			continue;
		}
		if (isUnsafeName(entry.name)) {
			skipped.unsafeName += 1;
			continue;
		}
		if (entry.encrypted) {
			skipped.encrypted += 1;
			continue;
		}
		if (entry.uncompressedSize > limits.maxInstanceBytes) {
			skipped.oversized += 1;
			continue;
		}
		let named: ReturnType<typeof readInstanceInfo>;
		try {
			const head = await entryPrefix(
				file,
				entry,
				directory.dataLimit,
				Math.min(HEAD_BYTES, entry.uncompressedSize),
			);
			named = readInstanceInfo(head);
		} catch (error) {
			if (error instanceof ZipError && error.code === 'import.too-large')
				throw error;
			skipped.corrupt += 1;
			continue;
		}
		if (!named.ok) {
			if (named.reason === 'dicomdir') skipped.dicomdir += 1;
			else if (named.reason === 'unsupported-transfer-syntax')
				skipped.unsupported += 1;
			else skipped.notDicom += 1;
			continue;
		}
		const { info } = named;
		const identity = `${info.studyInstanceUid}|${info.sopInstanceUid}`;
		if (seen.has(identity)) {
			skipped.duplicate += 1;
			continue;
		}
		counter += 1;
		let key: string;
		try {
			key = await quarantine.put(
				importId,
				`${counter}.dcm`,
				entryBytes(file, entry, directory.dataLimit),
				entry.uncompressedSize,
			);
		} catch (error) {
			if (error instanceof ZipError) {
				if (error.code === 'import.too-large') throw error;
				// A bad checksum is found after the last byte: the object is removed with the import
				// at the end, so only the count matters here.
				skipped.corrupt += 1;
				continue;
			}
			throw error;
		}
		seen.add(identity);
		instances.push({
			key,
			size: entry.uncompressedSize,
			studyInstanceUid: info.studyInstanceUid,
			seriesInstanceUid: info.seriesInstanceUid,
			sopInstanceUid: info.sopInstanceUid,
		});
		let study = studies.get(info.studyInstanceUid);
		if (!study) {
			study = {
				studyInstanceUid: info.studyInstanceUid,
				dicomPatient: info.patient,
				studyDate: info.studyDate,
				modalities: new Set(),
				description: info.description,
				instanceCount: 0,
				patientIds: new Set(),
			};
			studies.set(info.studyInstanceUid, study);
		}
		study.instanceCount += 1;
		study.patientIds.add(info.patient.id);
		if (info.modality) study.modalities.add(info.modality);
		study.studyDate ??= info.studyDate;
		study.description ??= info.description;
	}

	const errors: ImportIssue[] = [];
	for (const study of studies.values()) {
		if (study.patientIds.size > 1)
			errors.push({
				code: 'import.patient-mismatch',
				message: 'The instances of this study name more than one patient id.',
				studyInstanceUid: study.studyInstanceUid,
			});
	}
	return {
		instances,
		studies: [...studies.values()].map((study) => ({
			studyInstanceUid: study.studyInstanceUid,
			dicomPatient: study.dicomPatient,
			studyDate: study.studyDate,
			modalities: [...study.modalities].sort(),
			description: study.description,
			instanceCount: study.instanceCount,
		})),
		skipped,
		errors,
	};
}
