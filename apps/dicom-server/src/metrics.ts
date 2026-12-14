/**
 * A tiny Prometheus text registry. @softistx/telemetry carries logs and
 * spans only (its metrics are not built yet), so the counters this service
 * exposes at `/metrics` live here: request counts and durations by route and
 * status class, and one gauge per dependency. Labels are fixed vocabularies
 * (a route template, a status class), never an identifier or a patient name.
 */

export interface Metrics {
	observeRequest(
		route: string,
		method: string,
		status: number,
		seconds: number,
	): void;
	setDependency(name: string, up: boolean): void;
	render(): string;
}

function escapeLabel(value: string): string {
	return value
		.replace(/\\/g, '\\\\')
		.replace(/"/g, '\\"')
		.replace(/\n/g, '\\n');
}

export function createMetrics(): Metrics {
	const requests = new Map<string, { count: number; sum: number }>();
	const dependencies = new Map<string, boolean>();

	return {
		observeRequest(route, method, status, seconds) {
			const key = `${method}\u0000${route}\u0000${Math.floor(status / 100)}xx`;
			const entry = requests.get(key) ?? { count: 0, sum: 0 };
			entry.count += 1;
			entry.sum += seconds;
			requests.set(key, entry);
		},
		setDependency(name, up) {
			dependencies.set(name, up);
		},
		render() {
			const lines = [
				'# HELP dicom_http_requests_total HTTP requests by method, route template and status class.',
				'# TYPE dicom_http_requests_total counter',
			];
			for (const [key, { count }] of requests) {
				const [method, route, status] = key.split('\u0000') as [
					string,
					string,
					string,
				];
				lines.push(
					`dicom_http_requests_total{method="${method}",route="${escapeLabel(route)}",status="${status}"} ${count}`,
				);
			}
			lines.push(
				'# HELP dicom_http_request_duration_seconds_sum Total time spent answering requests.',
				'# TYPE dicom_http_request_duration_seconds_sum counter',
			);
			for (const [key, { sum }] of requests) {
				const [method, route, status] = key.split('\u0000') as [
					string,
					string,
					string,
				];
				lines.push(
					`dicom_http_request_duration_seconds_sum{method="${method}",route="${escapeLabel(route)}",status="${status}"} ${sum.toFixed(6)}`,
				);
			}
			lines.push(
				'# HELP dicom_dependency_up Whether the last readiness check of a dependency passed (1) or failed (0).',
				'# TYPE dicom_dependency_up gauge',
			);
			for (const [name, up] of dependencies) {
				lines.push(
					`dicom_dependency_up{dependency="${escapeLabel(name)}"} ${up ? 1 : 0}`,
				);
			}
			return `${lines.join('\n')}\n`;
		},
	};
}
