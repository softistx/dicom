/**
 * The DICOMweb paths the gateway serves, parsed strictly. A path is read
 * segment by segment against a whitelist and Orthanc's path is rebuilt from the
 * parsed pieces, never from the request's text, so nothing in the URL can
 * climb out of a study (`..`, an encoded slash, a smuggled segment) or reach
 * an Orthanc route that is not listed here.
 */

const UID = /^[0-9]+(\.[0-9]+)*$/;
const FRAMES = /^[1-9][0-9]{0,5}(,[1-9][0-9]{0,5}){0,63}$/;
const BULK_SEGMENT = /^[0-9A-Za-z]{1,16}$/;
const MAX_BULK_DEPTH = 8;
const MAX_PATH_LENGTH = 1024;

/** Orthanc's DICOMweb root (`DicomWeb.Root` in orthanc.json). */
export const ORTHANC_ROOT = '/dicom-web';

export const isUid = (value: string): boolean =>
	value.length <= 64 && UID.test(value);

export type Level = 'studies' | 'series' | 'instances';

export type Target =
	/** QIDO-RS: a search. `study` is set when the path names one. */
	| {
			readonly kind: 'qido';
			readonly level: Level;
			readonly study: string | undefined;
			readonly orthancPath: string;
	  }
	/** WADO-RS metadata, frames, rendered, thumbnail, bulkdata. */
	| {
			readonly kind: 'wado';
			readonly study: string;
			readonly orthancPath: string;
	  }
	/** The zip of a study. */
	| { readonly kind: 'archive'; readonly study: string };

/** What a viewer fetches in bursts. */
export const isFrames = (target: Target): boolean =>
	target.kind === 'wado' && target.orthancPath.includes('/frames/');

/** Targets whose JSON answer holds retrieve links: searches and metadata. */
export function carriesLinks(target: Target): boolean {
	return (
		target.kind === 'qido' ||
		(target.kind === 'wado' && target.orthancPath.endsWith('/metadata'))
	);
}

/** The audit path: rebuilt from the parsed target, never the request's text. */
export function pathOf(target: Target): string {
	if (target.kind === 'archive') return `studies/${target.study}/archive`;
	return target.orthancPath.slice(ORTHANC_ROOT.length + 1);
}

/**
 * `rest` is what follows `/v1/dicomweb/`, raw (never decoded). Returns
 * undefined for anything that is not a served path.
 */
export function parseDicomwebPath(rest: string): Target | undefined {
	if (rest.length === 0 || rest.length > MAX_PATH_LENGTH) return undefined;
	const parts = rest.split('/');
	// A trailing slash, an empty segment, a dot segment or any `%` is refused:
	// the segments below are all [0-9A-Za-z.] only.
	for (const part of parts) {
		if (part === '' || part === '.' || part === '..') return undefined;
		if (!/^[0-9A-Za-z._,-]+$/.test(part)) return undefined;
	}

	const [first] = parts;
	if (first === 'studies' || first === 'series' || first === 'instances') {
		if (parts.length === 1)
			return {
				kind: 'qido',
				level: first,
				study: undefined,
				orthancPath: `${ORTHANC_ROOT}/${first}`,
			};
		// Series and instances are only reached through their study.
		if (first !== 'studies') return undefined;
	} else return undefined;

	const study = parts[1];
	if (study === undefined || !isUid(study)) return undefined;
	return parseStudyTail(study, parts.slice(2));
}

/** What follows `studies/{study}`. */
function parseStudyTail(study: string, tail: string[]): Target | undefined {
	const base = `${ORTHANC_ROOT}/studies/${study}`;

	if (tail.length === 0) return undefined; // retrieving a whole study is the archive's job
	const [t0, t1] = tail;

	if (tail.length === 1) {
		if (t0 === 'series' || t0 === 'instances')
			return {
				kind: 'qido',
				level: t0,
				study,
				orthancPath: `${base}/${t0}`,
			};
		if (t0 === 'archive') return { kind: 'archive', study };
		if (t0 === 'metadata' || t0 === 'rendered' || t0 === 'thumbnail')
			return { kind: 'wado', study, orthancPath: `${base}/${t0}` };
		return undefined;
	}

	if (t0 !== 'series') return undefined;
	const series = t1;
	if (series === undefined || !isUid(series)) return undefined;
	return parseSeriesTail(study, `${base}/series/${series}`, tail.slice(2));
}

/** What follows `series/{series}` in a study. */
function parseSeriesTail(
	study: string,
	seriesPath: string,
	afterSeries: string[],
): Target | undefined {
	if (afterSeries.length === 0) return undefined;
	if (afterSeries.length === 1) {
		const leaf = afterSeries[0];
		if (leaf === 'instances')
			return {
				kind: 'qido',
				level: 'instances',
				study,
				orthancPath: `${seriesPath}/instances`,
			};
		if (leaf === 'metadata' || leaf === 'rendered' || leaf === 'thumbnail')
			return { kind: 'wado', study, orthancPath: `${seriesPath}/${leaf}` };
		return undefined;
	}

	if (afterSeries[0] !== 'instances') return undefined;
	const instance = afterSeries[1];
	if (instance === undefined || !isUid(instance)) return undefined;
	const instancePath = `${seriesPath}/instances/${instance}`;
	return parseInstanceTail(study, instancePath, afterSeries.slice(2));
}

/** What follows `instances/{instance}` in a series. */
function parseInstanceTail(
	study: string,
	instancePath: string,
	leafParts: string[],
): Target | undefined {
	const [l0, l1, l2] = leafParts;
	if (
		leafParts.length === 1 &&
		(l0 === 'metadata' || l0 === 'rendered' || l0 === 'thumbnail')
	)
		return { kind: 'wado', study, orthancPath: `${instancePath}/${l0}` };
	if (l0 === 'frames' && l1 !== undefined && FRAMES.test(l1)) {
		if (leafParts.length === 2)
			return {
				kind: 'wado',
				study,
				orthancPath: `${instancePath}/frames/${l1}`,
			};
		if (leafParts.length === 3 && (l2 === 'rendered' || l2 === 'thumbnail'))
			return {
				kind: 'wado',
				study,
				orthancPath: `${instancePath}/frames/${l1}/${l2}`,
			};
		return undefined;
	}
	if (
		(l0 === 'bulkdata' || l0 === 'bulk') &&
		leafParts.length >= 2 &&
		leafParts.length - 1 <= MAX_BULK_DEPTH &&
		leafParts.slice(1).every((segment) => BULK_SEGMENT.test(segment))
	)
		return {
			kind: 'wado',
			study,
			orthancPath: `${instancePath}/${leafParts.join('/')}`,
		};
	return undefined;
}
