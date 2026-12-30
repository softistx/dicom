import type { KeyboardEvent, RefObject } from 'react';
import { keyAction } from './keys';
import type { StackController } from './stack';

/** The keyboard of an image: runs the key's action on the pane's controller. */
export function keyDownHandler(ref: RefObject<StackController | null>) {
	return (event: KeyboardEvent<HTMLDivElement>): void => {
		const controller = ref.current;
		const action = controller ? keyAction(event) : null;
		if (!controller || !action) return;
		event.preventDefault();
		switch (action.type) {
			case 'scroll':
				controller.scrollBy(action.delta);
				break;
			case 'scrollTo':
				controller.scrollTo(action.to === 'first' ? 0 : controller.count - 1);
				break;
			case 'cine':
				controller.cine.toggle();
				break;
			case 'stop':
				controller.cine.stop();
				break;
			case 'pan':
				controller.tools.panBy(action.dx, action.dy);
				break;
			case 'zoom':
				controller.tools.zoomBy(action.factor);
				break;
			case 'window':
				controller.tools.windowBy(action.width, action.center);
				break;
		}
	};
}
