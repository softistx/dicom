import { describe, expect, it } from 'bun:test';
import { down, fakeClavix, up } from './app-harness';

const { build } = fakeClavix();

describe('/health', () => {
	it('reports each dependency and answers 200 when all are up', async () => {
		const { app } = build({ orthanc: up, redis: up, s3: up });
		const response = await app.request('/health');
		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			status: string;
			checks: Record<string, { status: string }>;
		};
		expect(body.status).toBe('ok');
		expect(Object.keys(body.checks).sort()).toEqual(['orthanc', 'redis', 's3']);
	});

	it('answers 503 and names the dependency that is down, without its error text', async () => {
		const { app } = build({ orthanc: up, redis: down, s3: up });
		const response = await app.request('/health');
		expect(response.status).toBe(503);
		const text = await response.text();
		const body = JSON.parse(text) as {
			checks: Record<string, { status: string }>;
		};
		expect(body.checks['redis']?.status).toBe('down');
		expect(body.checks['orthanc']?.status).toBe('ok');
		expect(text).not.toContain('10.0.0.5');
	});

	it('answers 503 for a dependency that returns false or hangs', async () => {
		const { app } = build({
			orthanc: () => false,
			redis: () => new Promise(() => {}),
			s3: up,
		});
		const response = await app.request('/health');
		expect(response.status).toBe(503);
		const body = (await response.json()) as {
			checks: Record<string, { status: string; reason?: string }>;
		};
		expect(body.checks['orthanc']?.status).toBe('down');
		expect(body.checks['redis']?.reason).toBe('timeout');
	});

	it('keeps liveness up while a dependency is down', async () => {
		const { app } = build({ orthanc: down });
		expect((await app.request('/live')).status).toBe(200);
	});
});

describe('/metrics', () => {
	it('exposes request counters and one gauge per dependency', async () => {
		const { app } = build({ orthanc: up, redis: down });
		await app.request('/health');
		const text = await (await app.request('/metrics')).text();
		expect(text).toContain('dicom_dependency_up{dependency="orthanc"} 1');
		expect(text).toContain('dicom_dependency_up{dependency="redis"} 0');
		expect(text).toContain(
			'dicom_http_requests_total{method="GET",route="/health",status="5xx"} 1',
		);
	});
});
