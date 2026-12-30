import { useMemo, useRef, useState } from 'react';
import { resolveMessages } from './messages';
import { canReformat } from './mpr';
import type { ReadingTool } from './reading-tools';
import type { DicomViewerProps } from './types';
import { useActiveStudy } from './use-active-study';
import { useKeyImages } from './use-key-images';
import {
	useForgetMeasurements,
	useMeasureLabels,
	useMeasurements,
} from './use-measurements';
import { usePhoneWidth } from './use-phone-width';
import {
	useReadingTool,
	useReadOnlyTools,
	withoutMeasure,
} from './use-reading-tool';
import { useStudyDownload } from './use-study-download';
import { useTicketSession } from './use-ticket-session';
import { useLayoutFallback, useViewerLayout } from './use-viewer-layout';
import { useViewerPanes } from './use-viewer-panes';
import { viewModes } from './view-modes';

/** The state of the viewer and what its parts can do with it. */
export function useViewerModel(props: DicomViewerProps) {
	const { studies, readOnly = false } = props;
	const rootRef = useRef<HTMLDivElement>(null);
	const phone = usePhoneWidth(rootRef);
	const [studiesOpen, setStudiesOpen] = useState(false);
	const messages = useMemo(
		() => resolveMessages(props.messages),
		[props.messages],
	);
	const { root, session } = useTicketSession(
		props.dicomWebRoot,
		props.getTicket,
	);
	const study = useActiveStudy(studies);
	const measurements = useMeasurements(props.onMeasurementsChange);
	const reading = useReadingTool(readOnly);
	const layout = useViewerLayout(studies, study.activeStudy);
	const panes = useViewerPanes({
		session,
		root,
		studyUid: study.activeStudy,
		priorUid: layout.partner?.studyInstanceUid,
		comparing: layout.comparing,
		sync: layout.sync,
		mode: layout.layout === 'mpr' ? 'mpr' : 'stack',
		toolRef: reading.toolRef,
		readOnlyRef: reading.readOnlyRef,
		onError: props.onError,
		onAnnotations: measurements.collect,
	});
	const { loader, prior } = panes;
	const { frame, series, controllerRef, loadedRef, activeSeries } = loader;
	const labels = useMeasureLabels(loader.anchors, measurements.measures);

	const reformat = canReformat(series);
	const mprOn = layout.layout === 'mpr' && reformat;
	useLayoutFallback(layout, series, reformat);

	function pickTool(next: ReadingTool): void {
		reading.setTool(next);
		controllerRef.current?.tools.select(next);
		prior.controllerRef.current?.tools.select(withoutMeasure(next));
	}

	useReadOnlyTools(readOnly, controllerRef, activeSeries, reading.setTool);
	useForgetMeasurements(activeSeries, measurements.forget);

	const keys = useKeyImages({
		controllerRef,
		loadedRef,
		series,
		frame,
		labels,
		messages,
		onKeyImage: props.onKeyImage,
		onError: props.onError,
	});
	const download = useStudyDownload(props, study.activeStudy, messages);
	const compareEnabled = props.compare ?? !readOnly;

	return {
		messages,
		rootRef,
		phone,
		studiesOpen,
		setStudiesOpen,
		readOnly,
		dark: props.chrome === 'dark',
		studies,
		...study,
		layout,
		...panes,
		tool: reading.tool,
		pickTool,
		measures: measurements.measures,
		labels,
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
		keys: props.onKeyImage && !readOnly ? keys : undefined,
		download,
	};
}

export type ViewerModel = ReturnType<typeof useViewerModel>;
