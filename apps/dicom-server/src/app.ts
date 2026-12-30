import { alxia, health } from '@softistx/alxia';
import type { ClavixVerifier } from '@softistx/alxia-clavix';
import { createLogger } from '@softistx/telemetry';
import { machineScope, SCOPES } from './auth';
import { type DicomwebDeps, dicomwebRoutes } from './dicomweb/routes';
import { importContentRoute, importRoutes } from './imports/routes';
import { disabledImports, type ImportService } from './imports/service';
import type { Metrics } from './metrics';
import { ticketRoutes } from './tickets/routes';
import type { TicketService } from './tickets/tickets';
import { deleteWorklist, putWorklist, type WorklistStore } from './worklist';

/** What a dependency check needs: it throws (or returns false) when the dependency is down. */
export type Check = () => Promise<unknown> | unknown;

export interface AppDependencies {
	readonly verifier: Pick<ClavixVerifier, 'bearer'>;
	readonly metrics: Metrics;
	readonly tickets: TicketService;
	/** The DICOMweb gateway's Orthanc client and audit sink; the routes are mounted when given. */
	readonly dicomweb?: Omit<DicomwebDeps, 'tickets'>;
	/** The CD and zip import; its routes are mounted when given. */
	readonly imports?: ImportService;
	/** Readiness checks by name: `orthanc`, `redis`, `s3`. */
	readonly checks: Readonly<Record<string, Check>>;
	readonly healthTimeoutMs: number;
	readonly worklist: WorklistStore;
	readonly version?: string;
}

const log = createLogger('dicom-server.http');

/**
 * The app, built from its dependencies so a spec runs it on fakes with
 * `app.request()`.
 *
 * - `GET /live`: liveness, the process is up (the container's probe).
 * - `GET /health`: readiness, one entry per dependency (Orthanc, Redis, S3),
 *   503 when one is down. The consuming app treats imaging as degraded, never
 *   as its own failure, when this is not 200.
 * - `GET /metrics`: Prometheus text. Internal network only, never published.
 * - `/v1/dicomweb/*`: the DICOMweb gateway, behind a ticket (`Authorization: DicomTicket`).
 * - `PUT /v1/imports/{id}/content`: the import upload, behind its own ticket (`Authorization: ImportTicket`).
 * - `/v1/machine/*`, `/v1/tickets`, `/v1/imports`: behind a Clavix machine token (scopes `dicom:tickets`, `dicom:import`).
 */
export function createApp(deps: AppDependencies) {
	const { metrics } = deps;
	const imports = deps.imports ?? disabledImports;
	const checks = Object.fromEntries(
		Object.entries(deps.checks).map(([name, check]) => [
			name,
			async () => {
				try {
					const result = await check();
					const up = result !== false;
					metrics.setDependency(name, up);
					return result;
				} catch (error) {
					metrics.setDependency(name, false);
					throw error;
				}
			},
		]),
	);

	return (
		alxia()
			.use(async ({ request, route }, next) => {
				const started = performance.now();
				const response = await next();
				const seconds = (performance.now() - started) / 1000;
				const template = route ?? 'unmatched';
				metrics.observeRequest(
					template,
					request.method,
					response.status,
					seconds,
				);
				// Identifiers only: the route template and the status, never a path value or a body.
				log.info('request', {
					route: template,
					method: request.method,
					status: response.status,
				});
				return response;
			})
			.plugin(
				health({
					path: '/live',
					readyPath: '/health',
					checks,
					timeout: deps.healthTimeoutMs,
					cache: 1000,
					// Reachable on the internal network only: it names each dependency.
					details: true,
				}),
			)
			.get('/metrics', ({ set, reply }) => {
				set.headers.set('cache-control', 'no-store');
				return reply(200, metrics.render());
			})
			// Ticket-authenticated, never behind the machine guard of `/v1`.
			.group('/v1/dicomweb', (gateway) =>
				deps.dicomweb
					? gateway.plugin(
							dicomwebRoutes({ ...deps.dicomweb, tickets: deps.tickets }),
						)
					: gateway,
			)
			.group('/v1/imports', (upload) =>
				upload.plugin(importContentRoute(imports)),
			)
			.group('/v1', (v1) =>
				v1
					.use(deps.verifier.bearer())
					// Only a `client_credentials` token: a person's access token (same issuer,
					// same audience) is refused, since the consuming app's BFF never holds a
					// machine token and a user never calls these routes.
					.use(({ user, reply }, next) =>
						user.kind === 'machine'
							? next()
							: reply(403, {
									error: 'forbidden' as const,
									reason: 'not_machine' as const,
								}),
					)
					.put(
						'/worklist/:accessionNumber',
						{ bodyLimit: 64 * 1024 },
						machineScope(SCOPES.worklist),
						async ({ params, request, reply }) => {
							const body = await request.json().catch(() => undefined);
							const answer = await putWorklist(
								deps.worklist,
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
								deps.worklist,
								params.accessionNumber,
								organizationId,
							);
							return reply(answer.status, answer.body);
						},
					)
					// No scope on purpose: it returns the caller's own claims only, and serves
					// to diagnose a token that lacks a scope (docs/troubleshooting.md).
					.get('/machine/self', ({ user, reply }) =>
						reply(200, {
							clientId: user.clientId,
							tenant: user.tenant,
							scopes: user.scopes,
						}),
					)
					.plugin(ticketRoutes(deps.tickets))
					.plugin(importRoutes(imports)),
			)
	);
}

export type App = ReturnType<typeof createApp>;
