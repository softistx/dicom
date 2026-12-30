import { presetsFor } from './presets';
import { Toolbar } from './toolbar';
import type { ViewerModel } from './use-viewer-model';

/** The toolbar, wired to the pane it acts on. */
export function ViewerBar({ model }: { model: ViewerModel }) {
	const { loader, keys } = model;
	const { frame, series, controllerRef } = loader;
	return (
		<Toolbar
			messages={model.messages}
			tool={model.tool}
			onTool={model.pickTool}
			readOnly={model.readOnly}
			presets={presetsFor(series?.modality)}
			window={frame.window}
			onPreset={(preset) =>
				controllerRef.current?.tools.windowTo(preset.width, preset.center)
			}
			invert={frame.invert}
			onInvert={() => controllerRef.current?.tools.toggleInvert()}
			onReset={() => controllerRef.current?.tools.reset()}
			onClearMeasures={() => controllerRef.current?.tools.clearMeasures()}
			hasMeasures={model.measures.length > 0}
			disabled={frame.count === 0}
			modes={model.modes}
			phone={model.phone}
			cine={{
				playing: frame.playing,
				onToggle: () => controllerRef.current?.cine.toggle(),
			}}
			keyImage={
				keys
					? {
							marked: keys.marked,
							disabled: keys.disabled,
							onMark: () => void keys.markKeyImage(),
						}
					: undefined
			}
			download={model.download}
		/>
	);
}
