import { DicomWebError, errorFromStatus } from './dicomweb';
import type { TicketSession } from './ticket';

function stripTicketUrl(url: string | undefined): string | undefined {
	return url?.replace(/^wadors:/, '');
}

/** The loader words a refused frame as « got status 401 »; a request sent with the old ticket fails that way. */
function isUnauthorized(raw: unknown): boolean {
	const text = raw instanceof Error ? raw.message : String(raw);
	return /status 401\b/.test(text);
}

interface RecoveryOptions {
	session: Pick<TicketSession, 'generation' | 'fetch'>;
	/** Loads the stack again at the image on screen. */
	reload(): Promise<void> | undefined;
	fail(error: unknown): void;
}

/**
 * A frame failed: probe the relay once. The session renews the ticket on a 401; when
 * it did, the stack is loaded again, once per ticket generation. A frame that still
 * fails in the same generation is a decode failure, not an expired ticket.
 */
export function createRecovery(options: RecoveryOptions) {
	const { session, reload, fail } = options;
	let reloadedAt = -1;
	return async function recover(
		raw: unknown,
		imageId: string,
		signal: AbortSignal,
	): Promise<void> {
		const url = stripTicketUrl(imageId);
		try {
			const probe = await session.fetch(url ?? '', {
				headers: {
					// biome-ignore lint/style/useNamingConvention: HTTP header name
					Accept: 'multipart/related; type="application/octet-stream"',
				},
				signal,
			});
			void probe.body?.cancel();
			if (probe.ok) {
				if (reloadedAt !== session.generation) {
					reloadedAt = session.generation;
					await reload();
				} else if (!isUnauthorized(raw)) {
					// A 401 here is a request sent with the old ticket, still in flight when the stack reloaded.
					fail({ code: 'decode', message: String(raw) });
				}
				return;
			}
			fail(new DicomWebError(errorFromStatus(probe.status, url ?? '')));
		} catch (probeError) {
			if (!signal.aborted) fail(probeError);
		}
	};
}

export type Recover = ReturnType<typeof createRecovery>;
