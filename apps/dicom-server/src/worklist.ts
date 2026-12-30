// The accession-number rule is the one `@softistx/dicom` ships to the consuming app.
import { accessionNumberProblem } from '@softistx/dicom';
import { createLogger } from '@softistx/telemetry';
import { WorklistConflictError } from './worklist-conflict';
import { worklistBody } from './worklist-request';
import type { WorklistStore } from './worklist-store';

export { WorklistConflictError } from './worklist-conflict';
export { worklistDataset } from './worklist-dataset';
export { type WorklistRequest, worklistBody } from './worklist-request';
export {
	createWorklistStore,
	sweepWorklistTemporaries,
	type WorklistStore,
} from './worklist-store';

const log = createLogger('dicom-server.worklist');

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
