const messages = {
	'ticket.missing': 'An X-Dicom-Ticket header is required.',
	'dicomweb.not-found': 'No such DICOMweb resource.',
	'dicomweb.not-served': 'Only reading is served here.',
	'dicomweb.bad-header': 'A request header is not valid.',
	'dicomweb.upstream': 'The imaging store did not answer correctly.',
	'dicomweb.timeout': 'The imaging store did not answer in time.',
} as const;
type Code = keyof typeof messages;

export function failure(
	status: number,
	code: Code,
	extra?: HeadersInit,
): Response {
	const headers = new Headers(extra);
	headers.set('content-type', 'application/json');
	headers.set('cache-control', 'no-store');
	headers.set('x-content-type-options', 'nosniff');
	return new Response(JSON.stringify({ code, message: messages[code] }), {
		status,
		headers,
	});
}
