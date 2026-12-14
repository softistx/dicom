import {
	mkdir,
	readdir,
	readFile,
	rename,
	rm,
	writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { createLogger } from '@softistx/telemetry';
import { z } from 'zod';
// The accession-number rule is the one `@softistx/dicom` ships to the consuming app.
import {
	accessionNumberProblem,
	isPlainDicomText,
} from '../../../packages/dicom/src/accession';
import { type Element, encodeWorklistFile } from './dicom-file';
import type { OrthancClient } from './orthanc';
import { generateStudyUid, isUid } from './uid';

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

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar date, not only the right shape. */
function isCalendarDate(y: number, m: number, d: number): boolean {
	const date = new Date(Date.UTC(y, m - 1, d));
	return (
		date.getUTCFullYear() === y &&
		date.getUTCMonth() === m - 1 &&
		date.getUTCDate() === d
	);
}
function validDate(value: string): boolean {
	const [y, m, d] = value.split('-').map(Number);
	return isCalendarDate(y ?? 0, m ?? 0, d ?? 0);
}
function validStart(value: string): boolean {
	const m = START.exec(value);
	if (!m) return false;
	const [y, mo, d, h, mi, s] = m.slice(1).map((v) => Number(v ?? 0));
	return (
		isCalendarDate(y ?? 0, mo ?? 0, d ?? 0) &&
		(h ?? 0) < 24 &&
		(mi ?? 0) < 60 &&
		(s ?? 0) < 60
	);
}

const START =
	/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/;
const log = createLogger('dicom-server.worklist');
const text = (max: number) => z.string().min(1).max(max).refine(noBackslash);
// A backslash separates values in DICOM and control characters are not text.
// biome-ignore lint/suspicious/noControlCharactersInRegex: that is the point
const CONTROL = /[\u0000-\u001F\u007F]/;
function noBackslash(value: string) {
	return !value.includes('\\') && !CONTROL.test(value);
}
// Component names may not carry the PN separators.
const name = (max: number) => text(max).refine((value) => !/[\^=]/.test(value));

export const worklistBody = z.strictObject({
	organizationId: text(128),
	accessionNumber: z.string(),
	patient: z.strictObject({
		id: text(64),
		issuer: text(64),
		familyName: name(64),
		givenName: name(64),
		birthDate: z.string().regex(DATE).refine(validDate),
		sex: z.enum(['M', 'F', 'O']),
	}),
	procedure: z.strictObject({ code: text(16), description: text(64) }),
	modality: z.string().regex(/^[A-Z]{2}$/),
	stationAeTitle: z.string().min(1).max(16).refine(isPlainDicomText).optional(),
	scheduledStart: z.string().regex(START).refine(validStart),
	priority: z.enum(['routine', 'urgent', 'stat']),
	// A DICOM person name as the app has it (`Family^Given`); `=` would start another representation.
	requestingPhysician: text(64).refine((value) => !value.includes('=')),
	studyInstanceUid: z.string().refine(isUid).optional(),
});

export type WorklistRequest = z.infer<typeof worklistBody>;

export class WorklistConflictError extends Error {
	readonly code: 'worklist.conflict' | 'worklist.study-conflict';
	constructor(
		reason: string,
		code: 'worklist.conflict' | 'worklist.study-conflict' = 'worklist.conflict',
	) {
		super(reason);
		this.name = 'WorklistConflictError';
		this.code = code;
	}
}

interface Sidecar {
	readonly organizationId: string;
	readonly accessionNumber: string;
	readonly studyInstanceUid: string;
}

const PRIORITY = { routine: 'ROUTINE', urgent: 'HIGH', stat: 'STAT' } as const;

/** The DICOM dataset of a worklist answer for one entry. */
export function worklistDataset(request: WorklistRequest, studyUid: string) {
	const p = request.patient;
	const start = START.exec(request.scheduledStart);
	const [, y, mo, d, h, mi, s] = start ?? [];
	const el = (
		tag: readonly [number, number],
		vr: Element['vr'],
		value: string,
	): Element => ({ tag, vr, value });
	return [
		el([0x0008, 0x0005], 'CS', 'ISO_IR 192'),
		el([0x0008, 0x0050], 'SH', request.accessionNumber),
		el([0x0008, 0x0090], 'PN', ''),
		el([0x0010, 0x0010], 'PN', `${p.familyName}^${p.givenName}`),
		el([0x0010, 0x0020], 'LO', p.id),
		el([0x0010, 0x0021], 'LO', p.issuer),
		el([0x0010, 0x0030], 'DA', p.birthDate.replaceAll('-', '')),
		el([0x0010, 0x0040], 'CS', p.sex),
		el([0x0020, 0x000d], 'UI', studyUid),
		el([0x0032, 0x1032], 'PN', request.requestingPhysician),
		el([0x0032, 0x1060], 'LO', request.procedure.description),
		{
			tag: [0x0040, 0x0100] as const,
			items: [
				[
					el([0x0008, 0x0060], 'CS', request.modality),
					el([0x0040, 0x0001], 'AE', request.stationAeTitle ?? ''),
					el([0x0040, 0x0002], 'DA', `${y}${mo}${d}`),
					el([0x0040, 0x0003], 'TM', `${h}${mi}${s ?? '00'}`),
					el([0x0040, 0x0007], 'LO', request.procedure.description),
					{
						tag: [0x0040, 0x0008] as const,
						items: [
							[
								el([0x0008, 0x0100], 'SH', request.procedure.code),
								el([0x0008, 0x0102], 'SH', 'L'),
								el([0x0008, 0x0104], 'LO', request.procedure.description),
							],
						],
					},
					el([0x0040, 0x0009], 'SH', request.accessionNumber),
				],
			],
		},
		el([0x0040, 0x1001], 'SH', request.accessionNumber),
		el([0x0040, 0x1003], 'CS', PRIORITY[request.priority]),
	];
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

const fileKey = (accessionNumber: string) =>
	Buffer.from(accessionNumber, 'utf8').toString('hex');

export function createWorklistStore(options: {
	readonly directory: string;
	readonly uidRoot: string;
	/** Checks a client-supplied study UID against the studies Orthanc holds; none: not checked. */
	readonly orthanc?: Pick<OrthancClient, 'lookup' | 'getJson'>;
}): WorklistStore {
	const { directory } = options;
	// One writer per accession number at a time (one dicom-server per instance).
	const locks = new Map<string, Promise<unknown>>();
	function serial<T>(key: string, task: () => Promise<T>): Promise<T> {
		const run = (locks.get(key) ?? Promise.resolve()).then(task, task);
		const tail = run.catch(() => undefined);
		locks.set(key, tail);
		void tail.then(() => {
			if (locks.get(key) === tail) locks.delete(key);
		});
		return run;
	}

	async function readSidecar(key: string): Promise<Sidecar | null> {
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
	async function checkStudyUid(request: WorklistRequest): Promise<void> {
		if (!options.orthanc || !request.studyInstanceUid) return;
		const hits = await options.orthanc.lookup(request.studyInstanceUid);
		for (const hit of hits) {
			if (hit.Type !== 'Study' || !/^[0-9a-f-]{20,64}$/.test(hit.ID)) continue;
			const study = await options.orthanc.getJson<{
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

	async function atomicWrite(file: string, content: string | Uint8Array) {
		const temporary = join(directory, `.${file}.tmp`);
		await writeFile(temporary, content, { mode: 0o644 });
		await rename(temporary, join(directory, file));
	}

	return {
		put: (request) =>
			serial(request.accessionNumber, async () => {
				const key = fileKey(request.accessionNumber);
				await mkdir(directory, { recursive: true });
				const existing = await readSidecar(key);
				await checkStudyUid(request);
				if (existing) {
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
				const studyInstanceUid =
					request.studyInstanceUid ??
					existing?.studyInstanceUid ??
					generateStudyUid(options.uidRoot);
				const sidecar: Sidecar = {
					organizationId: request.organizationId,
					accessionNumber: request.accessionNumber,
					studyInstanceUid,
				};
				await atomicWrite(`${key}.json`, JSON.stringify(sidecar));
				await atomicWrite(
					`${key}.wl`,
					encodeWorklistFile(
						worklistDataset(request, studyInstanceUid),
						generateStudyUid(options.uidRoot),
					),
				);
				return { studyInstanceUid };
			}),
		remove: (accessionNumber, organizationId) =>
			serial(accessionNumber, async () => {
				const key = fileKey(accessionNumber);
				const existing = await readSidecar(key);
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
			}),
	};
}

export interface Answer {
	readonly status: 200 | 204 | 400 | 409 | 503;
	readonly body?: Record<string, unknown>;
}

const refuse = (
	status: 400 | 409 | 503,
	code: string,
	message: string,
): Answer => ({ status, body: { code, message } });

function failure(error: unknown): Answer {
	if (error instanceof WorklistConflictError) {
		return refuse(409, error.code, error.message);
	}
	// The system error code only (EACCES, ENOSPC...), never a path or a value.
	log.error('worklist write failed', {
		code: (error as { code?: unknown } | null)?.code ?? 'unknown',
	});
	return refuse(503, 'worklist.unavailable', 'The worklist cannot be written');
}

/** `PUT /v1/worklist/{accessionNumber}`: the body is checked, then written. */
export async function putWorklist(
	store: WorklistStore,
	accessionNumber: string,
	rawBody: unknown,
): Promise<Answer> {
	if (accessionNumberProblem(accessionNumber)) {
		return refuse(
			400,
			'worklist.invalid-accession',
			'The accession number is not a DICOM SH of at most 16 characters',
		);
	}
	const parsed = worklistBody.safeParse(rawBody);
	if (!parsed.success) {
		// The paths of the refused fields, never their values (patient data).
		const fields = [
			...new Set(parsed.error.issues.map((issue) => issue.path.join('.'))),
		];
		return {
			status: 400,
			body: {
				code: 'worklist.invalid',
				message: 'The worklist entry is not valid',
				fields,
			},
		};
	}
	if (parsed.data.accessionNumber !== accessionNumber) {
		return refuse(
			400,
			'worklist.invalid',
			'The accession number of the path and of the body differ',
		);
	}
	try {
		return { status: 200, body: await store.put(parsed.data) };
	} catch (error) {
		return failure(error);
	}
}

/** `DELETE /v1/worklist/{accessionNumber}`: removing an entry already gone succeeds. */
export async function deleteWorklist(
	store: WorklistStore,
	accessionNumber: string,
	organizationId: string | undefined,
): Promise<Answer> {
	if (accessionNumberProblem(accessionNumber)) {
		return refuse(
			400,
			'worklist.invalid-accession',
			'The accession number is not a DICOM SH of at most 16 characters',
		);
	}
	if (!organizationId) {
		return refuse(
			400,
			'worklist.invalid',
			'organizationId is required to cancel an entry',
		);
	}
	try {
		await store.remove(accessionNumber, organizationId);
		return { status: 204 };
	} catch (error) {
		return failure(error);
	}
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
