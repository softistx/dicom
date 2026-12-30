import type { ViewModes } from './toolbar-mode-group';
import type { ViewerMessages } from './types';
import type { useViewerLayout } from './use-viewer-layout';

interface ViewModesOptions {
	messages: ViewerMessages;
	layout: ReturnType<typeof useViewerLayout>;
	mprEnabled: boolean;
	compareEnabled: boolean;
	/** True once a series is on screen. */
	hasSeries: boolean;
	/** The series on screen can be reformatted in planes. */
	reformat: boolean;
	mprOn: boolean;
}

/** The layout buttons of the toolbar, each saying why it cannot be used. */
export function viewModes(options: ViewModesOptions): ViewModes {
	const { messages, hasSeries, reformat, mprOn } = options;
	const { pickLayout, partner, comparing, sync, setSync } = options.layout;
	return {
		...(options.mprEnabled
			? {
					mpr: {
						on: mprOn,
						unavailable: !hasSeries
							? messages.loading
							: reformat
								? null
								: messages.mprUnavailable,
						onToggle: () => pickLayout('mpr'),
					},
				}
			: {}),
		...(options.compareEnabled
			? {
					compare: {
						on: comparing,
						unavailable: !hasSeries
							? messages.loading
							: partner
								? null
								: messages.compareUnavailable,
						onToggle: () => pickLayout('compare'),
					},
					sync: comparing
						? {
								on: sync,
								unavailable: null,
								onToggle: () => setSync((now) => !now),
							}
						: undefined,
				}
			: {}),
	};
}
