import { EmptyState, Icon, ListTile } from '@softistx/material/components';
import { useEffect, useState } from 'react';
import type { ViewerMessages } from './types';

/** A key image of the series on screen, as the panel lists it. */
export interface KeyItem {
	id: string;
	/** 0-based position in the stack. */
	index: number;
	image: Blob;
	window?: { width: number; center: number };
}

/** The thumbnail of a key image, from the PNG the host also received. */
function KeyThumb({ image }: { image: Blob }) {
	const [url, setUrl] = useState<string>();
	useEffect(() => {
		const next = URL.createObjectURL(image);
		setUrl(next);
		return () => URL.revokeObjectURL(next);
	}, [image]);
	return url ? (
		<img className="dv-key-thumb" src={url} alt="" />
	) : (
		<Icon name="star" />
	);
}

export function KeyImagesList({
	messages,
	items,
	onPick,
}: {
	messages: ViewerMessages;
	items: readonly KeyItem[];
	onPick(item: KeyItem): void;
}) {
	return items.length === 0 ? (
		<EmptyState size="compact" kind="empty" title={messages.noKeyImages} />
	) : (
		<ul className="dv-list">
			{items.map((item) => (
				<ListTile
					as="li"
					key={item.id}
					size="sm"
					leading={<KeyThumb image={item.image} />}
					title={`${messages.image} ${item.index + 1}`}
					subtitle={
						item.window
							? `W ${item.window.width} L ${item.window.center}`
							: undefined
					}
					onClick={() => onPick(item)}
				/>
			))}
		</ul>
	);
}
