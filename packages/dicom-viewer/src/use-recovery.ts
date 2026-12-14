import { type RefObject, useMemo, useRef } from 'react';
import { createRecovery, type Recover } from './recovery';
import type { StackController } from './stack';
import type { TicketSession } from './ticket';

/** `recover(raw, imageId, signal)` for the frames the loader could not read. */
export function useRecovery(
	session: TicketSession,
	controllerRef: RefObject<StackController | null>,
	fail: (error: unknown) => void,
): Recover {
	const failRef = useRef(fail);
	failRef.current = fail;
	return useMemo(
		() =>
			createRecovery({
				session,
				reload: () => controllerRef.current?.reload(),
				fail: (error) => failRef.current(error),
			}),
		[session, controllerRef],
	);
}
