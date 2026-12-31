import type { SeriesSummary } from './dicomweb';
import { canReformat } from './mpr-orientations';
import type { ViewModes } from './toolbar-mode-group';
import type { DicomViewerProps, ViewerMessages } from './types';
import { useLayoutFallback, type useViewerLayout } from './use-viewer-layout';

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
function viewModes(options: ViewModesOptions): ViewModes {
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

/**
 * The layouts the study and the series on screen can serve: the planes and the
 * comparison, with the toolbar's buttons for them.
 */
export function useViewModes(
	props: DicomViewerProps,
	{
		messages,
		layout,
		series,
	}: {
		messages: ViewerMessages;
		layout: ReturnType<typeof useViewerLayout>;
		series: SeriesSummary | undefined;
	},
) {
	const { readOnly = false } = props;
	const reformat = canReformat(series);
	const mprOn = layout.layout === 'mpr' && reformat;
	useLayoutFallback(layout, series, reformat);
	const compareEnabled = props.compare ?? !readOnly;
	return {
		mprOn,
		compareEnabled,
		modes: viewModes({
			messages,
			layout,
			mprEnabled: props.mpr ?? !readOnly,
			compareEnabled,
			hasSeries: Boolean(series),
			reformat,
			mprOn,
		}),
	};
}
