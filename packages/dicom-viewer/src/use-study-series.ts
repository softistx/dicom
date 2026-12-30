import { useEffect, useRef, useState } from 'react';
import { fetchSeries, type SeriesSummary } from './dicomweb';
import type { TicketSession } from './ticket';
import type { ViewerError } from './types';

/** What the series to open first is matched on. */
export type PreferredSeries = Pick<SeriesSummary, 'modality' | 'description'>;

/** The series that matches the preferred one by modality, then description; else the first. */
function closest(
	list: SeriesSummary[],
	prefer: PreferredSeries | undefined,
): SeriesSummary | undefined {
	if (!prefer) return list[0];
	return (
		list.find(
			(item) =>
				item.modality === prefer.modality &&
				item.description === prefer.description,
		) ??
		list.find((item) => item.modality === prefer.modality) ??
		list[0]
	);
}

interface StudySeriesOptions {
	session: TicketSession;
	root: string;
	studyUid: string | undefined;
	/** A retry: the list is fetched again when it changes. */
	attempt: number;
	prefer: PreferredSeries | undefined;
	fail(raw: unknown): void;
	setLoading(loading: boolean): void;
	setError(error: ViewerError | null): void;
}

/** The series of a study, and which of them is open. */
export function useStudySeries(options: StudySeriesOptions) {
	const { session, root, studyUid, attempt, fail, setLoading, setError } =
		options;
	const preferRef = useRef(options.prefer);
	preferRef.current = options.prefer;
	const [seriesList, setSeriesList] = useState<SeriesSummary[]>([]);
	const [activeSeries, setActiveSeries] = useState<string | null>(null);

	useEffect(() => {
		if (!studyUid) {
			setSeriesList([]);
			setActiveSeries(null);
			setLoading(false);
			return;
		}
		const abort = new AbortController();
		setSeriesList([]);
		setActiveSeries(null);
		setError(null);
		setLoading(true);
		fetchSeries(session, root, studyUid, abort.signal)
			.then((list) => {
				setSeriesList(list);
				setActiveSeries(
					closest(list, preferRef.current)?.seriesInstanceUid ?? null,
				);
				if (list.length === 0) setLoading(false);
			})
			.catch((raw) => {
				if (!abort.signal.aborted) fail(raw);
			});
		return () => abort.abort();
	}, [studyUid, root, session, attempt, fail, setLoading, setError]);

	return { seriesList, activeSeries, setActiveSeries };
}
