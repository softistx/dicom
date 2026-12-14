import { describe, expect, it } from 'bun:test';
import { ConfigError, loadConfig } from './config';

const valid = {
	ORTHANC_URL: 'http://orthanc:8042/',
	ORTHANC_REST_USER: 'dicom-server',
	ORTHANC_REST_PASSWORD: 'x'.repeat(24),
	REDIS_URL: 'redis://redis:6379',
	S3_ENDPOINT: 'http://minio:9000',
	S3_REGION: 'us-east-1',
	S3_BUCKET: 'dicom',
	S3_ACCESS_KEY: 'access',
	S3_SECRET_KEY: 'secret-key',
	CLAVIX_ISSUER: 'https://tenant.clavix.example',
	CLAVIX_AUDIENCE: 'https://dicom.example',
};

describe('loadConfig', () => {
	it('parses a full environment and applies defaults', () => {
		const config = loadConfig(valid);
		expect(config.port).toBe(3000);
		expect(config.orthanc.url).toBe('http://orthanc:8042');
		expect(config.orthanc.timeoutMs).toBe(5000);
		expect(config.s3.bucket).toBe('dicom');
		expect(config.clavix.audience).toBe('https://dicom.example');
	});

	it('names every missing variable at once, never a value', () => {
		const {
			ORTHANC_URL: _a,
			REDIS_URL: _b,
			S3_SECRET_KEY: _c,
			...partial
		} = valid;
		try {
			loadConfig({
				...partial,
				ORTHANC_REST_PASSWORD: 'super-secret-value-123456',
			});
			throw new Error('expected a ConfigError');
		} catch (error) {
			expect(error).toBeInstanceOf(ConfigError);
			const refused = error as ConfigError;
			expect(refused.variables).toEqual([
				'ORTHANC_URL',
				'REDIS_URL',
				'S3_SECRET_KEY',
			]);
			expect(refused.message).not.toContain('super-secret-value');
		}
	});

	it('counts an empty variable as missing', () => {
		expect(() => loadConfig({ ...valid, S3_BUCKET: '' })).toThrow(/S3_BUCKET/);
	});

	it('refuses a wrong scheme and a bad port', () => {
		expect(() => loadConfig({ ...valid, REDIS_URL: 'http://redis' })).toThrow(
			/REDIS_URL/,
		);
		expect(() => loadConfig({ ...valid, PORT: '70000' })).toThrow(/PORT/);
	});
});

describe('worklist settings', () => {
	it('defaults the folder and the UID root, and refuses a bad root', () => {
		const config = loadConfig(valid);
		expect(config.worklist).toEqual({
			directory: '/var/lib/orthanc/worklists',
			uidRoot: '2.25',
		});
		expect(() => loadConfig({ ...valid, DICOM_UID_ROOT: 'not-a-uid' })).toThrow(
			/DICOM_UID_ROOT/,
		);
	});

	it('bounds the HTJ2K encoder by default', () => {
		const { htj2k } = loadConfig(valid);
		expect(htj2k.enabled).toBe(true);
		expect(htj2k.concurrency).toBe(2);
		expect(htj2k.frameTimeoutMs).toBe(60_000);
		expect(htj2k.cpuSeconds).toBe(120);
		expect(htj2k.memoryMb).toBe(1024);
		expect(htj2k.nice).toBe(10);
	});

	it('reads and refuses the HTJ2K variables', () => {
		const set = loadConfig({
			...valid,
			HTJ2K_ENABLED: 'false',
			HTJ2K_CONCURRENCY: '4',
			HTJ2K_CPU_SECONDS: '0',
		});
		expect(set.htj2k).toMatchObject({
			enabled: false,
			concurrency: 4,
			cpuSeconds: 0,
		});
		try {
			loadConfig({ ...valid, HTJ2K_CONCURRENCY: '0', HTJ2K_NICE: '40' });
			throw new Error('expected a ConfigError');
		} catch (error) {
			expect((error as ConfigError).variables).toEqual([
				'HTJ2K_CONCURRENCY',
				'HTJ2K_NICE',
			]);
		}
	});
});
