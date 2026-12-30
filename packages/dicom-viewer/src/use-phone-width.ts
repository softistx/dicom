import { type RefObject, useEffect, useState } from 'react';

/** True while the element is as narrow as a phone. */
export function usePhoneWidth(ref: RefObject<HTMLElement | null>): boolean {
	const [phone, setPhone] = useState(false);
	useEffect(() => {
		const element = ref.current;
		if (!element || typeof ResizeObserver === 'undefined') return;
		const observer = new ResizeObserver(([entry]) => {
			if (entry) setPhone(entry.contentRect.width <= 480);
		});
		observer.observe(element);
		return () => observer.disconnect();
	}, [ref]);
	return phone;
}
