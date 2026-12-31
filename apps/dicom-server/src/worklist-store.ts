import {
	mkdir,
	readdir,
	readFile,
	rename,
	rm,
	writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { encodeWorklistFile } from './dicom-file';
import type { OrthancClient } from './orthanc';
import { generateStudyUid } from './uid';
import { WorklistConflictError } from './worklist-conflict';
import { worklistDataset } from './worklist-dataset';
import type { WorklistRequest } from './worklist-request';

/**
 * The Modality Worklist (docs/contract.md). Orthanc's Worklists plugin answers
 * a modality's C-FIND from the `.wl` files of a folder and has no REST route to
 * add one, so this module writes them to that folder (the stack's
 * `orthanc-worklists` volume, shared with Orthanc, which only reads it).
 *
 * One entry is one `<hex of the accession number>.wl` plus a `.json` sidecar
 * holding what DICOM does not carry: the owning organisation and the study UID.
 * Both are written to a temporary name and renamed, the `.wl` last, so
 * Orthanc never reads half a file.
 */

interface Sidecar {
	readonly organizationId: string;
	readonly accessionNumber: string;
	readonly studyInstanceUid: string;
}

export interface WorklistStore {
	/** Writes or replaces the entry; returns the study UID it carries. */
	put(request: WorklistRequest): Promise<{ studyInstanceUid: string }>;
	/** Removes the entry; true when there was one. */
	remove(
		accessionNumber: string,
		organizationId: string | undefined,
	): Promise<boolean>;
}

interface WorklistStoreOptions {
	readonly directory: string;
	readonly uidRoot: string;
	/** Checks a client-supplied study UID against the studies Orthanc holds; none: not checked. */
	readonly orthanc?: Pick<OrthancClient, 'lookup' | 'getJson'>;
}

const fileKey = (accessionNumber: string) =>
	Buffer.from(accessionNumber, 'utf8').toString('hex');

/** Runs the tasks of one key one after the other. */
function serialByKey() {
	const locks = new Map<string, Promise<unknown>>();
	return function serial<T>(key: string, task: () => Promise<T>): Promise<T> {
		const run = (locks.get(key) ?? Promise.resolve()).then(task, task);
		const tail = run.catch(() => undefined);
		locks.set(key, tail);
		void tail.then(() => {
			if (locks.get(key) === tail) locks.delete(key);
		});
		return run;
	};
}

async function readSidecar(
	directory: string,
	key: string,
): Promise<Sidecar | null> {
	try {
		return JSON.parse(
			await readFile(join(directory, `${key}.json`), 'utf8'),
		) as Sidecar;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
		throw error;
	}
}

/** A study UID the client chose must not already belong to another patient. */
async function checkStudyUid(
	orthanc: WorklistStoreOptions['orthanc'],
	request: WorklistRequest,
): Promise<void> {
	if (!orthanc || !request.studyInstanceUid) return;
	const hits = await orthanc.lookup(request.studyInstanceUid);
	for (const hit of hits) {
		if (hit.Type !== 'Study' || !/^[0-9a-f-]{20,64}$/.test(hit.ID)) continue;
		const study = await orthanc.getJson<{
			// biome-ignore lint/style/useNamingConvention: Orthanc's JSON
			PatientMainDicomTags?: { PatientID?: string };
		}>(`/studies/${hit.ID}`);
		if (study.PatientMainDicomTags?.PatientID !== request.patient.id)
			throw new WorklistConflictError(
				'The study instance UID already belongs to another patient',
				'worklist.study-conflict',
			);
	}
}

async function atomicWrite(
	directory: string,
	file: string,
	content: string | Uint8Array,
) {
	const temporary = join(directory, `.${file}.tmp`);
	await writeFile(temporary, content, { mode: 0o644 });
	await rename(temporary, join(directory, file));
}

/** An entry is only replaced by its own organization, with the same study. */
function checkOwnEntry(existing: Sidecar, request: WorklistRequest) {
	if (existing.organizationId !== request.organizationId) {
		throw new WorklistConflictError(
			'The accession number belongs to another organization',
		);
	}
	if (
		request.studyInstanceUid &&
		request.studyInstanceUid !== existing.studyInstanceUid
	) {
		throw new WorklistConflictError(
			'The accession number already carries another study instance UID',
		);
	}
}

async function writeEntry(
	options: WorklistStoreOptions,
	request: WorklistRequest,
) {
	const { directory } = options;
	const key = fileKey(request.accessionNumber);
	await mkdir(directory, { recursive: true });
	const existing = await readSidecar(directory, key);
	await checkStudyUid(options.orthanc, request);
	if (existing) checkOwnEntry(existing, request);
	const studyInstanceUid =
		request.studyInstanceUid ??
		existing?.studyInstanceUid ??
		generateStudyUid(options.uidRoot);
	const sidecar: Sidecar = {
		organizationId: request.organizationId,
		accessionNumber: request.accessionNumber,
		studyInstanceUid,
	};
	await atomicWrite(directory, `${key}.json`, JSON.stringify(sidecar));
	await atomicWrite(
		directory,
		`${key}.wl`,
		encodeWorklistFile(
			worklistDataset(request, studyInstanceUid),
			generateStudyUid(options.uidRoot),
		),
	);
	return { studyInstanceUid };
}

async function removeEntry(
	directory: string,
	accessionNumber: string,
	organizationId: string | undefined,
): Promise<boolean> {
	const key = fileKey(accessionNumber);
	const existing = await readSidecar(directory, key);
	if (!existing) return false;
	if (existing.organizationId !== organizationId) {
		throw new WorklistConflictError(
			'The accession number belongs to another organization',
		);
	}
	// The `.wl` first: once it is gone the modality no longer sees the entry.
	await rm(join(directory, `${key}.wl`), { force: true });
	await rm(join(directory, `${key}.json`), { force: true });
	return true;
}

export function createWorklistStore(
	options: WorklistStoreOptions,
): WorklistStore {
	const { directory } = options;
	// One writer per accession number at a time (one dicom-server per instance).
	const serial = serialByKey();
	return {
		put: (request) =>
			serial(request.accessionNumber, () => writeEntry(options, request)),
		remove: (accessionNumber, organizationId) =>
			serial(accessionNumber, () =>
				removeEntry(directory, accessionNumber, organizationId),
			),
	};
}

/**
 * Removes the `.<file>.tmp` leftovers of a write the process did not finish
 * (a crash between the write and the rename). Run once at start, before the
 * server takes requests, so no writer of this process is mid-write. A missing
 * folder is not an error. Returns the number of files removed.
 */
export async function sweepWorklistTemporaries(
	directory: string,
): Promise<number> {
	let names: string[];
	try {
		names = await readdir(directory);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
		throw error;
	}
	const leftovers = names.filter(
		(name) => name.startsWith('.') && name.endsWith('.tmp'),
	);
	await Promise.all(
		leftovers.map((name) => rm(join(directory, name), { force: true })),
	);
	return leftovers.length;
}
