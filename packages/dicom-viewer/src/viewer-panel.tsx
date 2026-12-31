import { StudyPanel } from './study-panel';
import type { ViewerMeasurement } from './types';
import type { ViewerModel } from './use-viewer-model';

/** The study panel, wired to the viewer: what it lists and what a pick does. */
export function ViewerPanel({ model }: { model: ViewerModel }) {
	const { loader, layout, keys } = model;
	const { series, controllerRef, loadedRef } = loader;

	function imageOf(measurement: ViewerMeasurement): number | null {
		const at = loadedRef.current?.images.findIndex(
			(image) =>
				image.sopInstanceUid === measurement.sopInstanceUid &&
				image.frame === measurement.frame,
		);
		return at === undefined || at < 0 ? null : at + 1;
	}

	return (
		<StudyPanel
			messages={model.messages}
			seriesList={loader.seriesList}
			activeSeries={loader.activeSeries}
			onSeries={loader.setActiveSeries}
			studies={model.studies}
			currentStudy={model.currentStudy}
			activeStudy={model.activeStudy}
			onStudy={model.setActiveStudy}
			loading={loader.loading}
			open={model.studiesOpen}
			onOpenChange={model.setStudiesOpen}
			dark={model.dark}
			measures={
				model.readOnly
					? undefined
					: {
							items: model.measures,
							imageOf,
							onShow: (item) => {
								const at = imageOf(item);
								if (at !== null) controllerRef.current?.scrollTo(at - 1);
							},
							onDelete: (item) =>
								controllerRef.current?.tools.removeMeasure(item.id),
						}
			}
			keys={
				keys
					? {
							items: keys.keyImages.filter(
								(entry) =>
									entry.seriesInstanceUid === series?.seriesInstanceUid,
							),
							onShow: (entry) => controllerRef.current?.scrollTo(entry.index),
						}
					: undefined
			}
			compare={
				model.compareEnabled
					? {
							prior: layout.partner?.studyInstanceUid,
							active: layout.comparing,
							onCompare: (uid) => {
								layout.setPriorUid(uid);
								layout.setLayout('compare');
							},
						}
					: undefined
			}
		/>
	);
}
