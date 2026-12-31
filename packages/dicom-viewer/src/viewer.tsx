import type { DicomViewerProps } from './types';
import { useViewerModel } from './use-viewer-model';
import { ViewerBar } from './viewer-bar';
import { ViewerPanel } from './viewer-panel';
import { ViewerStage } from './viewer-stage';

/** The viewer. Import it through the package root, which loads this file on demand. */
export default function DicomViewerView(props: DicomViewerProps) {
	const model = useViewerModel(props);
	const { rootRef, dark, readOnly } = model;

	return (
		<div
			ref={rootRef}
			className={['dv', dark ? 'dark' : '', props.className ?? '']
				.filter(Boolean)
				.join(' ')}
			data-theme={dark ? 'dark' : undefined}
			data-chrome={dark ? 'dark' : undefined}
			data-read-only={readOnly || undefined}
		>
			{props.header ? <div className="dv-header">{props.header}</div> : null}
			<div className="dv-body">
				<ViewerPanel model={model} />

				<div className="dv-main">
					<div className="dv-bar">
						<ViewerBar model={model} />
					</div>
					<ViewerStage model={model} />
				</div>
			</div>
		</div>
	);
}
