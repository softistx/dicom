import {
	EmptyState,
	Icon,
	IconButton,
	ListTile,
} from '@softistx/material/components';
import type { ViewerMessages, ViewerStudy } from './types';

export interface PanelCompare {
	prior: string | undefined;
	active: boolean;
	onCompare(uid: string): void;
}

export function PriorsList({
	messages,
	studies,
	compare,
	onPick,
	onCompare,
}: {
	messages: ViewerMessages;
	/** Every study but the one on screen. */
	studies: readonly ViewerStudy[];
	compare: PanelCompare | undefined;
	onPick(uid: string): void;
	onCompare(uid: string): void;
}) {
	return studies.length === 0 ? (
		<EmptyState size="compact" kind="empty" title={messages.noPriors} />
	) : (
		<ul className="dv-list">
			{studies.map((study) => {
				const name = study.label ?? study.studyInstanceUid;
				return (
					<ListTile
						as="li"
						key={study.studyInstanceUid}
						size="sm"
						leading={<Icon name="clock-rotate-left" />}
						title={name}
						onClick={() => onPick(study.studyInstanceUid)}
						actions={
							compare ? (
								<IconButton
									variant="ghost"
									size="sm"
									aria-pressed={
										compare.active && compare.prior === study.studyInstanceUid
									}
									aria-label={`${messages.compare}: ${name}`}
									tooltip={`${messages.compare}: ${name}`}
									onClick={() => onCompare(study.studyInstanceUid)}
								>
									<Icon name="code-compare" />
								</IconButton>
							) : undefined
						}
					/>
				);
			})}
		</ul>
	);
}
