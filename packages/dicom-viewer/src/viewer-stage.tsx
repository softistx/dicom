import { ComparePane } from './compare-pane';
import { keyDownHandler } from './key-down';
import { MprPlanes } from './mpr-planes';
import { SliceRow } from './slice-row';
import type { ViewerModel } from './use-viewer-model';
import { ViewScreen } from './view-screen';

/** The images: the study on screen, the prior beside it, and the slice row. */
export function ViewerStage({ model }: { model: ViewerModel }) {
	const { messages, loader, mprOn } = model;
	const { frame, series, controllerRef } = loader;
	const { comparing, partner } = model.layout;
	const onKeyDown = keyDownHandler(controllerRef);

	return (
		<div className="dv-stage" data-layout={comparing ? 'compare' : 'solo'}>
			<div className="dv-views" data-layout={comparing ? 'compare' : 'solo'}>
				<div className={comparing ? 'dv-pane' : 'dv-solo'}>
					{comparing ? (
						<div className="dv-pane-head">
							<span className="dv-pane-title">
								{model.studies.find(
									(study) => study.studyInstanceUid === model.activeStudy,
								)?.label ?? messages.studies}
							</span>
						</div>
					) : null}
					<ViewScreen
						messages={messages}
						canvasRef={model.canvasRef}
						hideCanvas={mprOn}
						label={messages.viewport}
						onKeyDown={onKeyDown}
						series={series}
						frame={frame}
						labels={model.labels}
						loading={loader.loading}
						error={loader.error}
						onRetry={loader.retry}
						readOnly={model.readOnly}
						onOpenStudies={() => model.setStudiesOpen(true)}
						planes={
							mprOn ? (
								<MprPlanes
									messages={messages}
									refs={model.planeRefs}
									index={frame.index}
									count={frame.count}
									onKeyDown={onKeyDown}
								/>
							) : undefined
						}
					/>
				</div>
				{comparing && partner ? (
					<ComparePane model={model} partner={partner} />
				) : null}
			</div>

			<SliceRow
				messages={messages}
				index={frame.index}
				count={frame.count}
				onScrollTo={(index) => controllerRef.current?.scrollTo(index)}
			/>
		</div>
	);
}
