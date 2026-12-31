import type { Metrics } from './metrics';

/** What a dependency check needs: it throws (or returns false) when the dependency is down. */
export type Check = () => Promise<unknown> | unknown;

/** The readiness checks, each also reporting its outcome to the metrics. */
export function reportedChecks(
	checks: Readonly<Record<string, Check>>,
	metrics: Pick<Metrics, 'setDependency'>,
) {
	return Object.fromEntries(
		Object.entries(checks).map(([name, check]) => [
			name,
			async () => {
				try {
					const result = await check();
					const up = result !== false;
					metrics.setDependency(name, up);
					return result;
				} catch (error) {
					metrics.setDependency(name, false);
					throw error;
				}
			},
		]),
	);
}
