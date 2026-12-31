import { useEffect, useState } from 'react';
import type { ViewerStudy } from './types';

/** The study on screen: the host's current one, then whichever the reader picks. */
export function useActiveStudy(studies: readonly ViewerStudy[]) {
	const currentStudy =
		studies.find((study) => study.current)?.studyInstanceUid ??
		studies[0]?.studyInstanceUid;
	const [activeStudy, setActiveStudy] = useState<string | undefined>(
		currentStudy,
	);
	useEffect(() => {
		setActiveStudy(currentStudy);
	}, [currentStudy]);
	return { currentStudy, activeStudy, setActiveStudy };
}
