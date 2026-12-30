import {
	cache,
	type RenderingEngine,
	setVolumesForViewports,
	volumeLoader,
} from '@cornerstonejs/core';
import { CrosshairsTool, type Types as ToolTypes } from '@cornerstonejs/tools';
import type { LoadedSeries } from './dicomweb';
import { registerSeriesMetadata } from './series-metadata';

interface PlaneVolumeOptions {
	id: string;
	engine: RenderingEngine;
	viewportIds: string[];
	group: ToolTypes.IToolGroup;
	changed(): void;
}

/** The volume the planes show: built from the images of one series. */
export function createPlaneVolume(options: PlaneVolumeOptions) {
	const { engine, group, changed } = options;
	let imageIds: string[] = [];

	async function setVolume(): Promise<void> {
		const volumeId = `cornerstoneStreamingImageVolume:${options.id}-${Date.now()}`;
		const volume = await volumeLoader.createAndCacheVolume(volumeId, {
			imageIds,
		});
		(volume as { load?: () => void }).load?.();
		await setVolumesForViewports(engine, [{ volumeId }], options.viewportIds);
		engine.render();
		// Crosshair centre: the middle of the volume.
		const crosshairs = group.getToolInstance(CrosshairsTool.toolName) as
			| { computeToolCenter?: () => void }
			| undefined;
		crosshairs?.computeToolCenter?.();
		engine.render();
		changed();
	}

	return {
		get imageCount() {
			return imageIds.length;
		},
		has: (imageId: string): boolean => imageIds.includes(imageId),
		async show(series: LoadedSeries): Promise<void> {
			await registerSeriesMetadata(series);
			imageIds = series.images.map((image) => image.imageId);
			cache.purgeCache();
			await setVolume();
		},
		async reload(): Promise<void> {
			if (imageIds.length === 0) return;
			cache.purgeCache();
			await setVolume();
		},
	};
}
