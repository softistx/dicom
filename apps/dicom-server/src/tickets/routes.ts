import { definePlugin } from '@softistx/alxia';
import { machineScope, SCOPES } from '../auth';
import { MAX_TTL_SECONDS, type TicketService, ticketRequest } from './tickets';

const message = {
	'ticket.request': 'The ticket request is invalid.',
	'ticket.ttl': `ttlSeconds must be between 1 and ${MAX_TTL_SECONDS}.`,
} as const;

/**
 * `POST /v1/tickets` and `DELETE /v1/tickets/{ticketId}`, mounted behind the
 * machine guard of `/v1`, each also behind the `dicom:tickets` scope.
 */
export const ticketRoutes = (tickets: TicketService) =>
	definePlugin<{ user: { scopes: readonly string[] } }>()((app) =>
		app
			.post(
				'/tickets',
				{ bodyLimit: 64 * 1024 },
				machineScope(SCOPES.tickets),
				async ({ request, reply }) => {
					const body: unknown = await request.json().catch(() => undefined);
					const parsed = ticketRequest.safeParse(body);
					if (!parsed.success) {
						const code = parsed.error.issues.some(
							(issue) => issue.path[0] === 'ttlSeconds',
						)
							? 'ticket.ttl'
							: 'ticket.request';
						return reply(400, { code, message: message[code] });
					}
					if (
						parsed.data.ttlSeconds !== undefined &&
						parsed.data.ttlSeconds > MAX_TTL_SECONDS
					)
						return reply(400, {
							code: 'ticket.ttl',
							message: message['ticket.ttl'],
						});
					return reply(201, await tickets.issue(parsed.data));
				},
			)
			.delete(
				'/tickets/:ticketId',
				machineScope(SCOPES.tickets),
				async ({ params, reply }) => {
					await tickets.revoke(params.ticketId);
					return reply(204, null);
				},
			),
	);
