import { z } from 'zod';
import { ENCODER_ID } from './encoder';

/**
 * Where the derived HTJ2K frames live in object storage, beside (never in
 * place of) the originals Orthanc keeps. Every key carries the encoder id, so a
 * new encoder or new settings write next to the old frames and the manifest of
 * the new id decides what is served.
 *
 * The manifest is the commit marker: it is written last, so a study whose
 * manifest is absent is served as stored, whatever frames a half-finished job
 * left behind.
 */

/** The part of a bound `@softistx/s3` bucket the transcoder uses (a memory object in specs). */
export interface ObjectStore {
	put(
		key: string,
		body: Uint8Array | string,
		options?: { type?: string },
	): Promise<void>;
	bytes(key: string): Promise<Uint8Array | undefined>;
	exists(key: string): Promise<boolean>;
}

const instanceSchema = z.object({
	series: z.string(),
	frames: z.number().int().min(1),
});

export const manifestSchema = z.object({
	version: z.literal(1),
	encoder: z.string(),
	studyInstanceUid: z.string(),
	/** Instances the study held when the job ran. */
	instanceCount: z.number().int().min(0),
	/** The instances whose frames are all stored, by SOP instance UID. */
	instances: z.record(z.string(), instanceSchema),
	/** The instances left as stored, with the reason (compressed source, unsupported photometry…). */
	skipped: z.record(z.string(), z.string()),
	completedAt: z.string(),
});
export type Manifest = z.infer<typeof manifestSchema>;

const prefix = (study: string) => `htj2k/${ENCODER_ID}/${study}`;

export const manifestKey = (study: string) => `${prefix(study)}/manifest.json`;

export const frameKey = (
	study: string,
	series: string,
	instance: string,
	frame: number,
) => `${prefix(study)}/${series}/${instance}/${frame}.j2c`;

export async function readManifest(
	store: Pick<ObjectStore, 'bytes'>,
	study: string,
): Promise<Manifest | undefined> {
	const bytes = await store.bytes(manifestKey(study));
	if (!bytes) return undefined;
	try {
		const parsed = manifestSchema.safeParse(
			JSON.parse(new TextDecoder().decode(bytes)),
		);
		return parsed.success && parsed.data.studyInstanceUid === study
			? parsed.data
			: undefined;
	} catch {
		return undefined;
	}
}

export function writeManifest(
	store: Pick<ObjectStore, 'put'>,
	manifest: Manifest,
): Promise<void> {
	return store.put(
		manifestKey(manifest.studyInstanceUid),
		JSON.stringify(manifest),
		{ type: 'application/json' },
	);
}
