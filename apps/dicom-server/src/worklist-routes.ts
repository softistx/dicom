import { definePlugin } from '@softistx/alxia';
import { machineScope, SCOPES } from './auth';
import { deleteWorklist, putWorklist, type WorklistStore } from './worklist';

/**
 * `PUT` and `DELETE /v1/worklist/{accessionNumber}`, mounted behind the machine
 * guard of `/v1`, each also behind the `dicom:worklist` scope.
 */
export const worklistRoutes = (worklist: WorklistStore) =>
	definePlugin<{ user: { scopes: readonly string[] } }>()((app) =>
		app
			.put(
				'/worklist/:accessionNumber',
				{ bodyLimit: 64 * 1024 },
				machineScope(SCOPES.worklist),
				async ({ params, request, reply }) => {
					const body = await request.json().catch(() => undefined);
					const answer = await putWorklist(
						worklist,
						params.accessionNumber,
						body,
					);
					return reply(answer.status, answer.body);
				},
			)
			.delete(
				'/worklist/:accessionNumber',
				machineScope(SCOPES.worklist),
				async ({ params, request, reply }) => {
					const organizationId =
						new URL(request.url).searchParams.get('organizationId') ??
						undefined;
					const answer = await deleteWorklist(
						worklist,
						params.accessionNumber,
						organizationId,
					);
					return reply(answer.status, answer.body);
				},
			),
	);
