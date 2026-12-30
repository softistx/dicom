// biome-ignore lint/suspicious/noControlCharactersInRegex: header values never carry them
const CONTROL = /[\u0000-\u001f\u007f]/;
const RANGE = /^bytes=[0-9]*-[0-9]*(,[ ]?[0-9]*-[0-9]*){0,15}$/;

export interface ForwardedHeaders {
	accept?: string;
	range?: string;
}

/** The few request headers Orthanc gets, checked; undefined when one is malformed. */
export function forwardedHeaders(
	request: Request,
): ForwardedHeaders | undefined {
	const headers: ForwardedHeaders = {};
	const accept = request.headers.get('accept');
	if (accept !== null) {
		if (accept.length > 512 || CONTROL.test(accept)) return undefined;
		headers.accept = accept;
	}
	const range = request.headers.get('range');
	if (range !== null) {
		if (range.length > 256 || !RANGE.test(range)) return undefined;
		headers.range = range;
	}
	return headers;
}
