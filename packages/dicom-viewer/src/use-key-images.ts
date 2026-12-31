import { type RefObject, useRef, useState } from 'react';
import type { LoadedSeries, SeriesSummary } from './dicomweb';
import { keyImageOf } from './key-image';
import type { FrameState, StackController } from './stack';
import type { DicomViewerProps, ViewerMessages } from './types';

/** A key image the reader marked: kept so the panel can list and revisit it. */
export interface KeyEntry {
	id: string;
	seriesInstanceUid: string;
	/** 0-based position in the stack. */
	index: number;
	image: Blob;
	window?: { width: number; center: number };
}

interface KeyImagesOptions {
	controllerRef: RefObject<StackController | null>;
	loadedRef: RefObject<LoadedSeries | null>;
	series: SeriesSummary | undefined;
	frame: FrameState;
	/** The measurement texts drawn on the image. */
	labels: readonly { text: string; x: number; y: number }[];
	messages: ViewerMessages;
	onKeyImage: DicomViewerProps['onKeyImage'];
	onError: DicomViewerProps['onError'];
}

/** The key images the reader marked, and the marking of the image on screen. */
export function useKeyImages(options: KeyImagesOptions) {
	const { controllerRef, series, frame, labels, messages } = options;
	const onKeyImageRef = useRef(options.onKeyImage);
	onKeyImageRef.current = options.onKeyImage;
	const [keyImages, setKeyImages] = useState<readonly KeyEntry[]>([]);

	const current = options.loadedRef.current?.images[frame.index];
	const keyId = current ? `${current.sopInstanceUid}/${current.frame}` : '';

	const [capturing, setCapturing] = useState(false);
	async function markKeyImage(): Promise<void> {
		const controller = controllerRef.current;
		if (!current || !series || !controller || capturing) return;
		const win = frame.window;
		setCapturing(true);
		try {
			const image = await controller.capture(
				labels.map(({ text, x, y }) => ({ text, x, y })),
			);
			setKeyImages((previous) => [
				...previous.filter((entry) => entry.id !== keyId),
				{
					id: keyId,
					seriesInstanceUid: series.seriesInstanceUid,
					index: frame.index,
					image,
					...(win ? { window: win } : {}),
				},
			]);
			onKeyImageRef.current?.(
				keyImageOf(
					{
						studyInstanceUid: series.studyInstanceUid,
						seriesInstanceUid: series.seriesInstanceUid,
						sopInstanceUid: current.sopInstanceUid,
						frame: current.frame,
					},
					win,
					image,
				),
			);
		} catch {
			options.onError?.({ code: 'unknown', message: messages.keyImageFailed });
		} finally {
			setCapturing(false);
		}
	}

	return {
		keyImages,
		marked: keyImages.some((entry) => entry.id === keyId),
		disabled: !current || capturing,
		markKeyImage,
	};
}
