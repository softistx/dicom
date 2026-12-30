import { cache, type Types } from '@cornerstonejs/core';
import { utilities as toolUtilities } from '@cornerstonejs/tools';
import type { LoadedSeries } from './dicomweb';
import { registerSeriesMetadata } from './series-metadata';

interface StackImagesOptions {
	viewport: Types.IStackViewport;
	element: HTMLDivElement;
	/** The second pane of a comparison leaves Cornerstone's image cache alone. */
	secondary: boolean | undefined;
	changed(): void;
}

/** The images of the series on a stack viewport: showing, moving and loading again. */
export function createStackImages(options: StackImagesOptions) {
	const { viewport, element, secondary, changed } = options;
	let imageIds: string[] = [];

	async function setStack(index: number): Promise<void> {
		await viewport.setStack(imageIds, index);
		viewport.render();
		changed();
		toolUtilities.stackPrefetch?.enable(element);
	}

	return {
		get count() {
			return imageIds.length;
		},
		has: (imageId: string): boolean => imageIds.includes(imageId),
		async show(series: LoadedSeries, startIndex?: number): Promise<void> {
			await registerSeriesMetadata(series);
			imageIds = series.images.map((image) => image.imageId);
			if (!secondary) cache.purgeCache();
			await setStack(
				Math.min(
					startIndex ?? Math.floor(imageIds.length / 2),
					imageIds.length - 1,
				),
			);
		},
		scrollTo(index: number): void {
			const next = Math.max(0, Math.min(imageIds.length - 1, index));
			void viewport.scroll(next - viewport.getCurrentImageIdIndex());
		},
		async reload(): Promise<void> {
			if (imageIds.length === 0) return;
			if (!secondary) cache.purgeCache();
			await setStack(viewport.getCurrentImageIdIndex());
		},
	};
}
