// biome-ignore-all lint/style/useNamingConvention: Orthanc's REST JSON names its fields in PascalCase
import { createLogger } from '@softistx/telemetry';
import type { OrthancClient } from '../orthanc';
import type { DoseReports } from './dose-reports';
import type { OrganizationResolver } from './organization';
import type { EventsState } from './state';
import { readStudyDraft, type StudyEvents } from './study-events';

/**
 * Follows Orthanc's change feed and emits one event per stable study.
 *
 * Orthanc reports `StableStudy` once a study has received no instance for its
 * `StableAge` (the quiet period, `STUDY_QUIET_SECONDS`, which the compose files
 * hand to Orthanc as `ORTHANC__STABLE_AGE`), and again each time instances
 * arrive afterwards. The position in the feed is persisted after every handled
 * stable study and after every batch, so a restart resumes where it stopped and
 * a crash replays at most the change in hand (same `eventId`, and an emission
 * already recorded is skipped).
 */

const log = createLogger('dicom-server.events');

interface Change {
	readonly Seq: number;
	readonly ChangeType: string;
	readonly ResourceType: string;
	readonly ID: string;
}
interface Changes {
	readonly Changes: readonly Change[];
	readonly Done: boolean;
	readonly Last: number;
}

export interface FollowerOptions {
	readonly orthanc: OrthancClient;
	readonly state: EventsState;
	readonly events: StudyEvents;
	readonly organizations: OrganizationResolver;
	/** RDSR dose extraction, run on each stable study (slice 10); none when absent. */
	readonly doseReports?: DoseReports;
	/** Changes read per request. */
	readonly batchSize?: number;
	/** Wait between two reads when the feed is drained. */
	readonly pollMs?: number;
	/** Replaced in specs. */
	readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export interface Follower {
	/** Reads the feed until it is drained; returns the events emitted. */
	runOnce(): Promise<number>;
	/** Starts the polling loop; failures are logged and retried, never thrown. */
	start(): void;
	/** Stops the loop and waits for the read in hand. */
	stop(): Promise<void>;
}

const abortableSleep = (ms: number, signal: AbortSignal) =>
	new Promise<void>((resolve) => {
		if (signal.aborted) return resolve();
		const timer = setTimeout(done, ms);
		function done() {
			clearTimeout(timer);
			signal.removeEventListener('abort', done);
			resolve();
		}
		signal.addEventListener('abort', done, { once: true });
	});

export function createFollower(options: FollowerOptions): Follower {
	const batchSize = options.batchSize ?? 100;
	const pollMs = options.pollMs ?? 2000;
	const sleep = options.sleep ?? abortableSleep;
	let running: Promise<void> | undefined;
	let controller: AbortController | undefined;

	async function runOnce(): Promise<number> {
		let since = await options.state.getSince();
		let emitted = 0;
		for (;;) {
			const page = await options.orthanc.getJson<Changes>(
				`/changes?since=${since}&limit=${batchSize}`,
			);
			if (page.Last < since) {
				// Orthanc's index was recreated: its numbering starts over.
				log.warn('change feed went backwards, starting over', {
					since,
					last: page.Last,
				});
				since = 0;
				await options.state.setSince(0);
				continue;
			}
			for (const change of page.Changes) {
				if (
					change.ChangeType === 'StableStudy' &&
					change.ResourceType === 'Study'
				) {
					const draft = await readStudyDraft(
						options.orthanc,
						options.organizations,
						change.ID,
					);
					if (
						draft &&
						(await options.state.isImporting(draft.studyInstanceUid))
					) {
						// An import is still storing this study: its commit emits the event.
						log.info('stable study skipped, an import is committing it', {
							studyInstanceUid: draft.studyInstanceUid,
						});
					} else if (draft) {
						const result = await options.events.emit(draft, String(change.Seq));
						if (result === 'emitted') emitted += 1;
						await options.doseReports?.extract(change.ID, draft);
					}
					await options.state.setSince(change.Seq);
				}
				since = change.Seq;
			}
			// A drained or full page: everything up to `Last` is handled.
			since = Math.max(since, page.Last);
			await options.state.setSince(since);
			if (page.Done) return emitted;
		}
	}

	async function loop(signal: AbortSignal) {
		while (!signal.aborted) {
			try {
				await runOnce();
			} catch (error) {
				// Orthanc or Redis down: the position is kept, try again later.
				log.warn('study events read failed', {
					error: error instanceof Error ? error.message : 'unknown',
				});
			}
			await sleep(pollMs, signal);
		}
	}

	return {
		runOnce,
		start() {
			if (running) return;
			controller = new AbortController();
			running = loop(controller.signal);
		},
		async stop() {
			controller?.abort();
			await running;
			running = undefined;
		},
	};
}
