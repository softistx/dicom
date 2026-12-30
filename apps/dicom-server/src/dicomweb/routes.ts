import { definePlugin } from '@softistx/alxia';
import type { Htj2kServer } from '../htj2k/serve';
import type { OrthancClient, OrthancLookupHit } from '../orthanc';
import type { TicketService } from '../tickets/tickets';
import { type AuditSink, auditRequest, logAudit } from './audit';
import { BUFFERED_AT_ONCE, createSlots } from './buffer';
import type { Exchange } from './exchange';
import { forwardResource } from './forward-resource';
import { forwardedHeaders } from './forwarded-headers';
import { isFrames, pathOf } from './paths';
import { answerThrown, refuse } from './refusals';
import { searchTicketStudies } from './search-ticket-studies';
import { studyLookup } from './study-lookup';
import { ticketAccess } from './ticket-access';

export interface DicomwebDeps {
	readonly tickets: TicketService;
	readonly orthanc: Pick<OrthancClient, 'stream' | 'lookup'>;
	readonly audit?: AuditSink;
	/** Longest wait for Orthanc to start answering (a zip of a large study takes a while). */
	readonly timeoutMs?: number;
	/** Serves a stored HTJ2K frame when the client asks for one and the study was transcoded. */
	readonly htj2k?: Htj2kServer;
}

export const dicomwebRoutes = (deps: DicomwebDeps) => {
	const audit = deps.audit ?? logAudit;
	const timeoutMs = deps.timeoutMs;
	const studies = studyLookup(deps.orthanc, timeoutMs);
	const hold = createSlots(BUFFERED_AT_ONCE);

	return definePlugin()((app) =>
		app.all('/*', async ({ request, reply, set }) => {
			const started = performance.now();
			const fail: Exchange['fail'] = (status, code) =>
				refuse({ reply, set }, status, code);

			const access = await ticketAccess(request, deps.tickets);
			if ('refused' in access) return fail(...access.refused);
			const { record, target } = access;
			if (request.method !== 'GET') return fail(405, 'dicomweb.not-served');
			if (!target) return fail(404, 'dicomweb.not-found');

			const headers = forwardedHeaders(request);
			if (!headers) return fail(400, 'dicomweb.bad-header');

			const done = auditRequest(audit, {
				record,
				study: target.study,
				path: pathOf(target),
				started,
			});
			const exchange = { request, reply, set, fail, done, hold, timeoutMs };

			try {
				// Orthanc keys a study by (PatientID, UID): more than one holder is never served.
				let found: readonly OrthancLookupHit[] = [];
				if (target.study !== undefined) {
					found = await studies(target.study, { recent: isFrames(target) });
					if (found.length > 1) {
						done(409, 0, 'error');
						return fail(409, 'study.ambiguous');
					}
				}
				if (target.kind === 'qido' && target.study === undefined)
					return await searchTicketStudies(exchange, {
						orthanc: deps.orthanc,
						studies,
						record,
						target,
					});
				return await forwardResource(exchange, deps, {
					target,
					found,
					headers,
				});
			} catch (error) {
				return answerThrown(exchange, error);
			}
		}),
	);
};
