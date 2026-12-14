import type { ViewerMessages } from './types';

export const defaultMessages: ViewerMessages = {
	series: 'Series',
	priors: 'Priors',
	noPriors: 'No prior study.',
	scroll: 'Scroll',
	tools: 'Reading tools',
	image: 'Image',
	slice: 'Slice',
	previousSlice: 'Previous slice',
	nextSlice: 'Next slice',
	keyImage: 'Mark as key image',
	keyImageMarked: 'Key image marked',
	loading: 'Loading',
	lowQuality: 'Refining',
	retry: 'Retry',
	details: 'Details',
	unavailableTitle: 'Series unavailable',
	ticketExpired: 'Access to the study expired. Reload to get a new one.',
	forbidden: 'This study is not available to you.',
	notFound: 'The study or series was not found.',
	network: 'The images could not be reached. Check the connection.',
	decode: 'An image could not be decoded.',
	empty: 'This study has no viewable series.',
	readOnly: 'Read-only',
	viewport: 'Image',
	studies: 'Studies',
};

export function resolveMessages(
	overrides?: Partial<ViewerMessages>,
): ViewerMessages {
	return { ...defaultMessages, ...overrides };
}
