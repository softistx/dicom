import { definePlugin } from '@softistx/alxia';
import { machineScope, SCOPES } from '../auth';
import { refuse } from './context';
import type { ImportService } from './service';

/** The JSON routes carry a few hundred bytes at most. */
const JSON_BODY_LIMIT = 64 * 1024;

/** The token's client, and the organisation the query names (docs/import.md, "Who may use an import"). */
const callerOf = (user: { clientId: string }, request: Request) => ({
	clientId: user.clientId,
	organizationId:
		new URL(request.url).searchParams.get('organizationId') ?? undefined,
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `PUT /v1/imports/{importId}/content`: the upload, behind the upload ticket
 * (`Authorization: ImportTicket <ticket>`), never a machine token: the
 * consuming app's relay forwards the browser's bytes with the ticket it was
 * given. Mounted before the machine guard of `/v1`, like the DICOMweb gateway.
 *
 * The body is streamed to disk under the size cap; `bodyLimit` and the
 * server's `maxRequestBodySize` are both the cap, and the service counts the
 * bytes itself since neither trusts `Content-Length`.
 */
export const importContentRoute = (service: ImportService) =>
	definePlugin()((app) =>
		app.put(
			'/:importId/content',
			// A little headroom: the spool counts the exact cap and names the refusal; this is the backstop.
			{ bodyLimit: service.limits.maxBytes + 64 * 1024 },
			async ({ params, request, reply, set }) => {
				set.headers.set('cache-control', 'no-store');
				if (!UUID.test(params.importId)) {
					const refused = refuse(401, 'import.ticket');
					return reply(refused.status, refused.body);
				}
				const length = request.headers.get('content-length');
				const answer = await service.upload({
					importId: params.importId.toLowerCase(),
					authorization: request.headers.get('authorization'),
					body: request.body,
					contentLength:
						length !== null && /^\d+$/.test(length) ? Number(length) : null,
				});
				if (answer.status === 401)
					set.headers.set('www-authenticate', 'ImportTicket');
				return reply(answer.status, answer.body);
			},
		),
	);

/** `POST /v1/imports`, `GET`, `commit` and `DELETE`: behind the machine guard and the `dicom:import` scope. */
export const importRoutes = (service: ImportService) =>
	definePlugin<{ user: { scopes: readonly string[]; clientId: string } }>()(
		(app) =>
			app
				.post(
					'/imports',
					{ bodyLimit: JSON_BODY_LIMIT },
					machineScope(SCOPES.import),
					async ({ user, request, reply, set }) => {
						set.headers.set('cache-control', 'no-store');
						const body: unknown = await request.json().catch(() => undefined);
						const answer = await service.create(body, user.clientId);
						return reply(answer.status, answer.body);
					},
				)
				.get(
					'/imports/:importId',
					machineScope(SCOPES.import),
					async ({ params, user, request, reply, set }) => {
						set.headers.set('cache-control', 'no-store');
						const answer = await service.status(
							params.importId.toLowerCase(),
							callerOf(user, request),
						);
						return reply(answer.status, answer.body);
					},
				)
				.post(
					'/imports/:importId/commit',
					{ bodyLimit: JSON_BODY_LIMIT },
					machineScope(SCOPES.import),
					async ({ params, user, request, reply, set }) => {
						set.headers.set('cache-control', 'no-store');
						const body: unknown = await request.json().catch(() => undefined);
						const answer = await service.commit(
							params.importId.toLowerCase(),
							body,
							callerOf(user, request),
						);
						return reply(answer.status, answer.body);
					},
				)
				.delete(
					'/imports/:importId',
					machineScope(SCOPES.import),
					async ({ params, user, request, reply, set }) => {
						set.headers.set('cache-control', 'no-store');
						const answer = await service.abort(
							params.importId.toLowerCase(),
							callerOf(user, request),
						);
						return reply(answer.status, answer.body);
					},
				),
	);
