/**
 * Retrieve links in DICOMweb JSON. Orthanc writes `BulkDataURI` and
 * `RetrieveURL` (tag 00081190) as absolute URLs on its own origin. The gateway
 * never lets that origin out: a link under Orthanc's DICOMweb root becomes a
 * path under `/v1/dicomweb/`, and any other link is dropped.
 */
import { ORTHANC_ROOT } from './paths';

export const GATEWAY_PREFIX = '/v1/dicomweb/';

const ROOT = `${ORTHANC_ROOT}/`;
const RETRIEVE_URL_TAG = '00081190';
const MAX_DEPTH = 32;

/** The gateway path of one Orthanc link, or undefined when it is not under the root. */
export function gatewayLink(link: string): string | undefined {
	let path = link;
	if (/^https?:\/\//i.test(path)) {
		const slash = path.indexOf('/', path.indexOf('//') + 2);
		path = slash < 0 ? '' : path.slice(slash);
	}
	// Orthanc's own links carry no query, fragment or dot segment.
	if (!path.startsWith(ROOT) || /[?#\\%]/.test(path)) return undefined;
	const rest = path.slice(ROOT.length);
	if (
		rest.split('/').some((part) => part === '' || part === '.' || part === '..')
	)
		return undefined;
	return `${GATEWAY_PREFIX}${rest}`;
}

/**
 * Rewrites every `BulkDataURI` and `RetrieveURL` of a DICOM JSON value, in
 * place. Returns false when the value nests deeper than the walk goes: the
 * caller refuses it rather than let an unrewritten link out.
 */
export function rewriteLinks(value: unknown, depth = 0): boolean {
	if (typeof value !== 'object' || value === null) return true;
	if (depth > MAX_DEPTH) return false;
	if (Array.isArray(value)) {
		return value.every((item) => rewriteLinks(item, depth + 1));
	}
	const record = value as Record<string, unknown>;
	if (typeof record['BulkDataURI'] === 'string') {
		const link = gatewayLink(record['BulkDataURI']);
		if (link) record['BulkDataURI'] = link;
		else delete record['BulkDataURI'];
	} else if ('BulkDataURI' in record) delete record['BulkDataURI'];

	const retrieve = record[RETRIEVE_URL_TAG];
	if (typeof retrieve === 'object' && retrieve !== null) {
		const element = retrieve as Record<string, unknown>;
		if (Array.isArray(element['Value'])) {
			const links = element['Value']
				.flatMap((item) =>
					typeof item === 'string' ? [gatewayLink(item)] : [],
				)
				.filter((item): item is string => item !== undefined);
			if (links.length > 0) element['Value'] = links;
			else delete element['Value'];
		}
	}
	return Object.entries(record).every(
		([key, child]) =>
			key === RETRIEVE_URL_TAG || rewriteLinks(child, depth + 1),
	);
}
