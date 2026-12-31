import { type InstanceInfo, readInstanceInfo } from './instance-info';
import { type StudyDraft, summarizeStudies, tallyStudy } from './study-summary';
import {
	entryBytes,
	entryPrefix,
	isUnsafeName,
	readZipDirectory,
	type ZipEntry,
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

type Skips = { -readonly [K in keyof SkipCounts]: number };

/** Why the directory alone already rules a file entry out. */
function refusedEntry(
	entry: ZipEntry,
	limits: ArchiveLimits,
): keyof SkipCounts | undefined {
	if (entry.kind === 'symlink') return 'symlink';
	if (isUnsafeName(entry.name)) return 'unsafeName';
	if (entry.encrypted) return 'encrypted';
	if (entry.uncompressedSize > limits.maxInstanceBytes) return 'oversized';
	return undefined;
}

interface Source {
	readonly file: Blob;
	readonly entry: ZipEntry;
	readonly dataLimit: number;
}

/** Names the entry's instance from its head; counts it and answers nothing when it is not one. */
async function nameEntry(
	{ file, entry, dataLimit }: Source,
	skipped: Skips,
): Promise<InstanceInfo | undefined> {
	let named: ReturnType<typeof readInstanceInfo>;
	try {
		const head = await entryPrefix(
			file,
			entry,
			dataLimit,
			Math.min(HEAD_BYTES, entry.uncompressedSize),
		);
		named = readInstanceInfo(head);
	} catch (error) {
		if (error instanceof ZipError && error.code === 'import.too-large')
			throw error;
		skipped.corrupt += 1;
		return undefined;
	}
	if (named.ok) return named.info;
	if (named.reason === 'dicomdir') skipped.dicomdir += 1;
	else if (named.reason === 'unsupported-transfer-syntax')
		skipped.unsupported += 1;
	else skipped.notDicom += 1;
	return undefined;
}

/** Puts the entry in quarantine under `name`; nothing when it turns out corrupt. */
async function quarantineEntry(
	{ file, entry, dataLimit }: Source,
	target: { quarantine: Quarantine; importId: string; name: string },
	skipped: Skips,
): Promise<string | undefined> {
	try {
		return await target.quarantine.put(
			target.importId,
			target.name,
			entryBytes(file, entry, dataLimit),
			entry.uncompressedSize,
		);
	} catch (error) {
		if (error instanceof ZipError) {
			if (error.code === 'import.too-large') throw error;
			// A bad checksum is found after the last byte: the object is removed with the import
			// at the end, so only the count matters here.
			skipped.corrupt += 1;
			return undefined;
		}
		throw error;
	}
}

export async function parseArchive(
	file: Blob,
	importId: string,
	limits: ArchiveLimits,
	quarantine: Quarantine,
): Promise<ParsedArchive> {
	const directory = await readZipDirectory(file, limits);
	const skipped: Skips = { ...EMPTY_SKIPS };
	const instances: ManifestInstance[] = [];
	const studies = new Map<string, StudyDraft>();
	const seen = new Set<string>();
	let counter = 0;

	for (const entry of directory.entries) {
		if (entry.kind === 'directory') continue;
		const refused = refusedEntry(entry, limits);
		if (refused) {
			skipped[refused] += 1;
			continue;
		}
		const source = { file, entry, dataLimit: directory.dataLimit };
		const info = await nameEntry(source, skipped);
		if (!info) continue;
		const identity = `${info.studyInstanceUid}|${info.sopInstanceUid}`;
		if (seen.has(identity)) {
			skipped.duplicate += 1;
			continue;
		}
		counter += 1;
		const name = `${counter}.dcm`;
		const key = await quarantineEntry(
			source,
			{ quarantine, importId, name },
			skipped,
		);
		if (key === undefined) continue;
		seen.add(identity);
		instances.push({
			key,
			size: entry.uncompressedSize,
			studyInstanceUid: info.studyInstanceUid,
			seriesInstanceUid: info.seriesInstanceUid,
			sopInstanceUid: info.sopInstanceUid,
		});
		tallyStudy(studies, info);
	}

	return { instances, ...summarizeStudies(studies), skipped };
}
