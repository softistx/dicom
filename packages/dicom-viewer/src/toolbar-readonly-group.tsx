import {
	Badge,
	Icon,
	ToolbarGroup,
	ToolbarItemSlot,
} from '@softistx/material/components';
import type { ViewerMessages } from './types';

/** The read-only badge, pinned at the end of the toolbar. */
export function ReadOnlyGroup({ messages }: { messages: ViewerMessages }) {
	return (
		<ToolbarGroup label={messages.readOnly} priority="pinned">
			<ToolbarItemSlot
				label={messages.readOnly}
				fit={false}
				more={{ kind: 'none' }}
			>
				<Badge
					className="dv-badge--toolbar"
					variant="soft"
					icon={<Icon name="lock" />}
				>
					{messages.readOnly}
				</Badge>
			</ToolbarItemSlot>
		</ToolbarGroup>
	);
}
