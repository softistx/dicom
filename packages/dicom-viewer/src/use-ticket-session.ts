import { useEffect, useMemo, useRef } from 'react';
import { absoluteRoot } from './dicomweb';
import { registerSession } from './engine';
import { createTicketSession } from './ticket';
import type { TicketGetter } from './types';

/** The DICOMweb root and the ticket session its requests are signed with. */
export function useTicketSession(
	dicomWebRoot: string,
	getTicket: TicketGetter,
) {
	const getTicketRef = useRef(getTicket);
	getTicketRef.current = getTicket;

	const root = useMemo(() => absoluteRoot(dicomWebRoot), [dicomWebRoot]);
	const session = useMemo(
		() => createTicketSession((request) => getTicketRef.current(request)),
		[],
	);
	useEffect(() => registerSession(root, session), [root, session]);
	return { root, session };
}
