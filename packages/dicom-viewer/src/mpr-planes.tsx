import type { KeyboardEvent, RefObject } from 'react';
import { MPR_PLANES, type MprPlane } from './mpr-orientations';
import type { ViewerMessages } from './types';

interface MprPlanesProps {
	messages: ViewerMessages;
	refs: Record<MprPlane, RefObject<HTMLDivElement | null>>;
	index: number;
	count: number;
	onKeyDown(event: KeyboardEvent<HTMLDivElement>): void;
}

/** The three planes of an MPR: axial large on one side, coronal and sagittal stacked. */
export function MprPlanes(props: MprPlanesProps) {
	const { messages } = props;
	return (
		<div
			className="dv-planes"
			role="application"
			// biome-ignore lint/a11y/noNoninteractiveTabindex: the planes are a focusable application region for keyboard scrolling
			tabIndex={0}
			aria-label={messages.viewport}
			aria-roledescription={messages.viewport}
			onKeyDown={props.onKeyDown}
			onContextMenu={(event) => event.preventDefault()}
		>
			{MPR_PLANES.map((plane) => (
				<div key={plane} className="dv-plane" data-plane={plane}>
					<div ref={props.refs[plane]} className="dv-plane-canvas" />
					<p className="dv-overlay dv-overlay--tl dv-plane-label">
						{messages[plane]}
						{plane === 'axial' && props.count > 0
							? ` · ${props.index + 1} / ${props.count}`
							: ''}
					</p>
				</div>
			))}
		</div>
	);
}
