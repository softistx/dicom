import { describe, expect, it } from 'bun:test';
import { createMetrics } from './metrics';

describe('HTJ2K metrics', () => {
	it('renders job, frame and request counters and the queue gauges', () => {
		const metrics = createMetrics();
		metrics.count('dicom_htj2k_jobs_total', { outcome: 'done' });
		metrics.count('dicom_htj2k_jobs_total', { outcome: 'done' });
		metrics.count('dicom_htj2k_frames_total', { result: 'encoded' }, 5);
		metrics.count('dicom_htj2k_requests_total', { result: 'miss' });
		metrics.gauge('dicom_htj2k_jobs_queued', 3);
		const text = metrics.render();
		expect(text).toContain('dicom_htj2k_jobs_total{outcome="done"} 2');
		expect(text).toContain('dicom_htj2k_frames_total{result="encoded"} 5');
		expect(text).toContain('dicom_htj2k_requests_total{result="miss"} 1');
		expect(text).toContain('# TYPE dicom_htj2k_jobs_queued gauge');
		expect(text).toContain('dicom_htj2k_jobs_queued 3');
	});
});
