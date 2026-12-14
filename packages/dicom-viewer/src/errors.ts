import { DicomWebError } from './dicomweb';
import type { ViewerError, ViewerMessages } from './types';

/** The sentence shown for an error code. */
export function describe(error: ViewerError, messages: ViewerMessages): string {
	switch (error.code) {
		case 'ticket':
			return messages.ticketExpired;
		case 'forbidden':
			return messages.forbidden;
		case 'not-found':
			return messages.notFound;
		case 'network':
			return messages.network;
		case 'decode':
			return messages.decode;
		default:
			return messages.unavailableTitle;
	}
}

export function toViewerError(error: unknown): ViewerError {
	if (error instanceof DicomWebError) return error.viewerError;
	return {
		code: 'unknown',
		message: error instanceof Error ? error.message : String(error),
	};
}
