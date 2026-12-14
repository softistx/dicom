import { bindQueue, defineQueue } from '@softistx/redis';
import { createLogger } from '@softistx/telemetry';
import type { RedisClient } from 'bun';
import { z } from 'zod';
import type { StudyReceivedEvent } from '../../../../packages/dicom/src/events';
import type { StudyEventQueue } from '../events/study-events';
import type { Metrics } from '../metrics';
import type { Transcoder } from './transcode';

const log = createLogger('dicom-server.htj2k');

/** The transcode job queue (own name: queue names hold no colon). */
export const HTJ2K_QUEUE = 'dicom-htj2k-transcode';

export function defineHtj2kQueue(jobTimeoutMs: number) {
	return defineQueue({
		name: HTJ2K_QUEUE,
		schema: z.object({ studyInstanceUid: z.string().min(1) }),
		attempts: 3,
		backoff: { base: '30s' },
		timeout: jobTimeoutMs,
		keepCompleted: { age: '1h', count: 1000 },
	});
}

/**
 * Wraps the study-received queue: every event is added as before, then, best
 * effort, a transcode job is queued for the same study. The job id carries the
 * instance count, so a study sent again with more images is transcoded again
 * while a replay of the same event adds nothing. A failure to queue the job
 * never fails the event.
 */
export function withTranscodeOnReceived(
	events: StudyEventQueue,
	jobs: {
		add(
			data: { studyInstanceUid: string },
			options: { id: string },
		): Promise<unknown>;
	},
): StudyEventQueue {
	return {
		async add(data: StudyReceivedEvent, options) {
			const result = await events.add(data, options);
			try {
				await jobs.add(
					{ studyInstanceUid: data.studyInstanceUid },
					{ id: `${data.studyInstanceUid}@${data.instanceCount}` },
				);
			} catch (error) {
				log.warn('transcode job not queued', {
					study: data.studyInstanceUid,
					error: error instanceof Error ? error.message : String(error),
				});
			}
			return result;
		},
	};
}

export interface Htj2kWorker {
	stop(): Promise<void>;
}

/** Starts the worker and the gauges of the queue. Concurrency is one study at a time: frames inside it are bounded by the encoder. */
export function startHtj2kWorker(options: {
	client: RedisClient;
	jobTimeoutMs: number;
	transcoder: Transcoder;
	metrics: Pick<Metrics, 'count' | 'gauge'>;
	gaugeEveryMs?: number;
}): { queue: ReturnType<typeof bindHtj2k>; worker: Htj2kWorker } {
	const queue = bindHtj2k(options.client, options.jobTimeoutMs);
	const { metrics } = options;
	const worker = queue.work(
		async ({ data, signal }) => {
			await options.transcoder.transcodeStudy(data.studyInstanceUid, {
				signal,
			});
		},
		{ concurrency: 1 },
	);
	worker.on('completed', () =>
		metrics.count('dicom_htj2k_jobs_total', { outcome: 'done' }),
	);
	worker.on('failed', () =>
		metrics.count('dicom_htj2k_jobs_total', { outcome: 'failed' }),
	);
	worker.on('error', (error: unknown) =>
		log.warn('transcode worker error', {
			error: error instanceof Error ? error.message : String(error),
		}),
	);
	const refresh = async () => {
		try {
			const counts = await queue.counts();
			metrics.gauge('dicom_htj2k_jobs_queued', counts.waiting + counts.delayed);
			metrics.gauge('dicom_htj2k_jobs_active', counts.active);
		} catch {
			// Redis is down: the gauges keep their last value.
		}
	};
	const timer = setInterval(refresh, options.gaugeEveryMs ?? 15_000);
	timer.unref();
	void refresh();
	return {
		queue,
		worker: {
			async stop() {
				clearInterval(timer);
				await worker.close({ grace: 10_000 });
			},
		},
	};
}

function bindHtj2k(client: RedisClient, jobTimeoutMs: number) {
	return bindQueue(client, defineHtj2kQueue(jobTimeoutMs));
}
