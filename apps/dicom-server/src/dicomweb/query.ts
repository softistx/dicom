/**
 * What a QIDO-RS query may carry to Orthanc. Parameters are rebuilt from a
 * whitelist (paging, fuzzy matching, `includefield`, and matching attributes
 * named by an 8-digit tag or a keyword); the study constraint is always the
 * gateway's own, so a client cannot widen a search past its ticket by sending
 * `StudyInstanceUID` itself.
 */

const KEYWORD = /^[A-Za-z][A-Za-z0-9]{1,63}$/;
/** A tag path through sequences: `00081110.00081150`. */
const TAG_PATH = /^[0-9A-Fa-f]{8}(\.[0-9A-Fa-f]{8}){0,4}$/;
const MAX_VALUE = 256;
const MAX_PARAMS = 32;
// biome-ignore lint/suspicious/noControlCharactersInRegex: that is the point
const CONTROL = /[\u0000-\u001f\u007f]/;

/** Keys that name the study: the gateway sets this one itself. */
const STUDY_KEYS = new Set(['studyinstanceuid', '0020000d']);

export type QidoQuery =
	| {
			readonly ok: true;
			readonly params: [string, string][];
			readonly limit: number | undefined;
			readonly offset: number;
	  }
	| { readonly ok: false };

const isStudyKey = (key: string) =>
	STUDY_KEYS.has(key.replace(/[^0-9A-Za-z]/g, '').toLowerCase());

/**
 * `search` is the raw query string. Study constraints the client sent are
 * returned in `studies` (a ticket check intersects them with its own list); the
 * rest passes when it is well formed, and anything else makes the query invalid.
 */
export function sanitizeQido(search: URLSearchParams): QidoQuery & {
	readonly studies: readonly string[];
} {
	const params: [string, string][] = [];
	const studies: string[] = [];
	let limit: number | undefined;
	let offset = 0;
	let count = 0;
	for (const [key, value] of search) {
		if (++count > MAX_PARAMS || value.length > MAX_VALUE || CONTROL.test(value))
			return { ok: false, studies };
		if (isStudyKey(key)) {
			studies.push(...value.split(/[\\,]/));
			continue;
		}
		switch (key.toLowerCase()) {
			case 'limit':
			case 'offset': {
				if (!/^[0-9]{1,6}$/.test(value)) return { ok: false, studies };
				if (key.toLowerCase() === 'limit') limit = Number(value);
				else offset = Number(value);
				continue;
			}
			case 'fuzzymatching':
				if (value !== 'true' && value !== 'false')
					return { ok: false, studies };
				params.push(['fuzzymatching', value]);
				continue;
			case 'includefield':
				for (const field of value.split(',')) {
					if (field !== 'all' && !TAG_PATH.test(field) && !KEYWORD.test(field))
						return { ok: false, studies };
				}
				params.push(['includefield', value]);
				continue;
		}
		if (!TAG_PATH.test(key) && !KEYWORD.test(key))
			return { ok: false, studies };
		params.push([key, value]);
	}
	return { ok: true, params, limit, offset, studies };
}
