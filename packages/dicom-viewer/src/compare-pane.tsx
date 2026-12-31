import { SelectField } from '@softistx/material/components';
import { keyDownHandler } from './key-down';
import type { ViewerStudy } from './types';
import type { ViewerModel } from './use-viewer-model';
import { ViewScreen } from './view-screen';

/** The second pane of a comparison: the prior, picked when there are several. */
export function ComparePane({
	model,
	partner,
}: {
	model: ViewerModel;
	partner: ViewerStudy;
}) {
	const { messages, prior, priorCanvasRef } = model;
	const { priors, setPriorUid } = model.layout;
	return (
		<div className="dv-pane">
			<div className="dv-pane-head">
				{priors.length > 1 ? (
					<SelectField
						className="dv-prior"
						size="sm"
						aria-label={messages.priorStudy}
						value={partner.studyInstanceUid}
						options={priors.map((study) => ({
							value: study.studyInstanceUid,
							label: study.label ?? study.studyInstanceUid,
						}))}
						onValueChange={setPriorUid}
					/>
				) : (
					<span className="dv-pane-title">
						{partner.label ?? messages.priorStudy}
					</span>
				)}
			</div>
			<ViewScreen
				messages={messages}
				canvasRef={priorCanvasRef}
				label={messages.priorStudy}
				onKeyDown={keyDownHandler(prior.controllerRef)}
				series={prior.series}
				frame={prior.frame}
				loading={prior.loading}
				error={prior.error}
				onRetry={prior.retry}
				readOnly
				pane
			/>
		</div>
	);
}
