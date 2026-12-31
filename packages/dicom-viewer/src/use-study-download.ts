import { useState } from 'react';
import type { DicomViewerProps, ViewerMessages } from './types';

/** The download action of the study on screen; undefined when the host gave none. */
export function useStudyDownload(
	{ onRequestDownload, onError }: DicomViewerProps,
	activeStudy: string | undefined,
	messages: ViewerMessages,
) {
	const [downloading, setDownloading] = useState(false);
	async function download(): Promise<void> {
		if (!onRequestDownload || !activeStudy || downloading) return;
		setDownloading(true);
		try {
			await onRequestDownload(activeStudy);
		} catch {
			onError?.({ code: 'unknown', message: messages.downloadFailed });
		} finally {
			setDownloading(false);
		}
	}
	return onRequestDownload
		? { busy: downloading, onDownload: () => void download() }
		: undefined;
}
