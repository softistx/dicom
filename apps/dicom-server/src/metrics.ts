// biome-ignore-all lint/style/useNamingConvention: Prometheus metric names are snake_case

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
	/** Adds to a counter of the fixed {@link SERIES} list; labels are fixed vocabularies too. */
	count(
		name: CounterName,
		labels?: Readonly<Record<string, string>>,
		by?: number,
	): void;
	/** Sets a gauge of the fixed {@link SERIES} list. */
	gauge(
		name: GaugeName,
		value: number,
		labels?: Readonly<Record<string, string>>,
	): void;
	render(): string;
}

/** The series other modules report, with their help text: a name outside this list does not compile. */
const SERIES = {
	dicom_htj2k_jobs_total: {
		type: 'counter',
		help: 'HTJ2K transcoding jobs finished, by outcome (done, failed).',
	},
	dicom_htj2k_frames_total: {
		type: 'counter',
		help: 'Frames the transcoder handled, by result (encoded, reused, failed).',
	},
	dicom_htj2k_requests_total: {
		type: 'counter',
		help: 'Frame requests that accepted HTJ2K, by result (served, miss, error).',
	},
	dicom_htj2k_jobs_queued: {
		type: 'gauge',
		help: 'HTJ2K transcoding jobs waiting for a worker.',
	},
	dicom_htj2k_jobs_active: {
		type: 'gauge',
		help: 'HTJ2K transcoding jobs running.',
	},
} as const;

type SeriesName = keyof typeof SERIES;
export type CounterName = {
	[K in SeriesName]: (typeof SERIES)[K]['type'] extends 'counter' ? K : never;
}[SeriesName];
export type GaugeName = {
	[K in SeriesName]: (typeof SERIES)[K]['type'] extends 'gauge' ? K : never;
}[SeriesName];

const labelText = (labels: Readonly<Record<string, string>> | undefined) => {
	const entries = Object.entries(labels ?? {}).sort(([a], [b]) =>
		a.localeCompare(b),
	);
	return entries.length === 0
		? ''
		: `{${entries.map(([key, value]) => `${key}="${escapeLabel(value)}"`).join(',')}}`;
};

function escapeLabel(value: string): string {
	return value
		.replace(/\\/g, '\\\\')
		.replace(/"/g, '\\"')
		.replace(/\n/g, '\\n');
}

export function createMetrics(): Metrics {
	const requests = new Map<string, { count: number; sum: number }>();
	const dependencies = new Map<string, boolean>();
	const series = new Map<SeriesName, Map<string, number>>();
	const bump = (
		name: SeriesName,
		labels: Readonly<Record<string, string>> | undefined,
		apply: (current: number) => number,
	) => {
		const values = series.get(name) ?? new Map<string, number>();
		const key = labelText(labels);
		values.set(key, apply(values.get(key) ?? 0));
		series.set(name, values);
	};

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
		count(name, labels, by = 1) {
			bump(name, labels, (current) => current + by);
		},
		gauge(name, value, labels) {
			bump(name, labels, () => value);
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
			for (const [name, values] of series) {
				const { type, help } = SERIES[name];
				lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
				for (const [labels, value] of values)
					lines.push(`${name}${labels} ${value}`);
			}
			return `${lines.join('\n')}\n`;
		},
	};
}
