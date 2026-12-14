import { describe, expect, it } from 'bun:test';
import { redisDoseState } from './dose-reports';
import { redisEventsState } from './state';

function fakeClient() {
	const calls: Array<[string, ...string[]]> = [];
	return {
		calls,
		get: async () => null,
		set: async () => 'OK',
		hget: async () => null,
		hset: async (key: string, field: string, value: string) => {
			calls.push(['HSET', key, field, value]);
			return 1;
		},
		send: async (command: string, args: string[]) => {
			calls.push([command, ...args]);
			return [1];
		},
	};
}

describe('retention of the emitted markers', () => {
	it('gives each study marker its own expiry', async () => {
		const client = fakeClient();
		await redisEventsState(client, 3600).setEmitted('1.2.3', 4);
		expect(client.calls).toEqual([
			['HSET', 'dicom:events:emitted', '1.2.3', '4'],
			['HEXPIRE', 'dicom:events:emitted', '3600', 'FIELDS', '1', '1.2.3'],
		]);
	});

	it('does the same for the dose markers, 90 days by default', async () => {
		const client = fakeClient();
		await redisDoseState(client).setEmitted('1.2.3', 'abc');
		expect(client.calls[1]).toEqual([
			'HEXPIRE',
			'dicom:events:dose-emitted',
			String(90 * 24 * 3600),
			'FIELDS',
			'1',
			'1.2.3',
		]);
	});
});
