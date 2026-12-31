import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from '@softistx/material/components';
import { useState } from 'react';
import { type StudyContent, StudyTabs, type Tab } from './study-tabs';

interface StudyPanelProps extends StudyContent {
	/** The study sheet (phone), controlled so the image's chip can open it. */
	open: boolean;
	onOpenChange(open: boolean): void;
	/** Dark chrome: the portaled sheet wears the same scope as the viewer. */
	dark?: boolean;
}

/**
 * The left panel: the series of the study on screen, its priors and its measures. On a
 * phone it folds into one bar that opens the same content in a bottom sheet, so the
 * image keeps the screen.
 */
export function StudyPanel({
	open,
	onOpenChange: setOpen,
	dark,
	...content
}: StudyPanelProps) {
	const { messages, seriesList, activeSeries } = content;
	const [tab, setTab] = useState<Tab>('series');
	const summary =
		seriesList.find((item) => item.seriesInstanceUid === activeSeries)
			?.description || messages.studies;

	return (
		<aside className="dv-panel" aria-label={messages.studies}>
			<div className="dv-panel-body">
				<StudyTabs {...content} tab={tab} onTab={setTab} />
			</div>
			<Sheet open={open} onOpenChange={setOpen}>
				<SheetContent
					side="bottom"
					className={dark ? 'dv-sheet dark' : 'dv-sheet'}
					data-chrome={dark ? 'dark' : undefined}
					withCloseButton
				>
					<SheetHeader>
						<SheetTitle>{messages.studies}</SheetTitle>
						<SheetDescription className="dv-sr">{summary}</SheetDescription>
					</SheetHeader>
					<div className="dv-sheet-body">
						<StudyTabs
							{...content}
							tab={tab}
							onTab={setTab}
							onPicked={() => setOpen(false)}
						/>
					</div>
				</SheetContent>
			</Sheet>
		</aside>
	);
}
