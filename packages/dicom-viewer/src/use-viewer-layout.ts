import { useEffect, useState } from 'react';
import type { SeriesSummary } from './dicomweb';
import type { ViewerStudy } from './types';

export type Layout = 'stack' | 'mpr' | 'compare';

/** The layout on screen and, for a comparison, the prior put beside the study. */
export function useViewerLayout(
	studies: readonly ViewerStudy[],
	activeStudy: string | undefined,
) {
	const [layout, setLayout] = useState<Layout>('stack');
	const [sync, setSync] = useState(true);
	const [priorUid, setPriorUid] = useState<string | undefined>();
	const priors = studies.filter(
		(study) => study.studyInstanceUid !== activeStudy,
	);
	const partner =
		priors.find((study) => study.studyInstanceUid === priorUid) ?? priors[0];
	const comparing = layout === 'compare' && partner !== undefined;

	function pickLayout(next: Layout): void {
		setLayout((now) => (now === next ? 'stack' : next));
	}

	return {
		layout,
		setLayout,
		pickLayout,
		sync,
		setSync,
		setPriorUid,
		priors,
		partner,
		comparing,
	};
}

/** A layout the series or the study cannot serve falls back to the stack. */
export function useLayoutFallback(
	{
		layout,
		setLayout,
		partner,
	}: Pick<
		ReturnType<typeof useViewerLayout>,
		'layout' | 'setLayout' | 'partner'
	>,
	series: SeriesSummary | undefined,
	reformat: boolean,
): void {
	useEffect(() => {
		if (layout === 'mpr' && series && !reformat) setLayout('stack');
		if (layout === 'compare' && !partner) setLayout('stack');
	}, [layout, series, reformat, partner, setLayout]);
}
