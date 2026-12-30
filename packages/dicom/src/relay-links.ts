export const UPSTREAM_PREFIX = '/v1/dicomweb/';
export const SEGMENT = /^[0-9A-Za-z._,-]+$/;
/** Metadata is held in memory to rewrite its links: bounded, it is never pixel data. */
const MAX_REWRITE_BYTES = 32 * 1024 * 1024;
const MAX_REWRITE_DEPTH = 32;

export async function readLimited(
	body: ReadableStream<Uint8Array>,
): Promise<string | undefined> {
	const reader = body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > MAX_REWRITE_BYTES) {
			await reader.cancel().catch(() => undefined);
			return undefined;
		}
		chunks.push(value);
	}
	return Buffer.concat(chunks).toString('utf8');
}

/** `/v1/dicomweb/...` becomes `<mount>/...`; any other link is dropped. */
function mounted(link: string, mount: string): string | undefined {
	if (!link.startsWith(UPSTREAM_PREFIX)) return undefined;
	const rest = link.slice(UPSTREAM_PREFIX.length);
	if (
		!rest
			.split('/')
			.every((part) => SEGMENT.test(part) && part !== '.' && part !== '..')
	)
		return undefined;
	return `${mount}/${rest}`;
}

/** False when the value nests too deep to be walked: the caller refuses it. */
export function rewriteLinks(
	value: unknown,
	mount: string,
	depth = 0,
): boolean {
	if (typeof value !== 'object' || value === null) return true;
	if (depth > MAX_REWRITE_DEPTH) return false;
	if (Array.isArray(value))
		return value.every((item) => rewriteLinks(item, mount, depth + 1));
	const record = value as Record<string, unknown>;
	if ('BulkDataURI' in record) {
		const link =
			typeof record['BulkDataURI'] === 'string'
				? mounted(record['BulkDataURI'], mount)
				: undefined;
		if (link) record['BulkDataURI'] = link;
		else delete record['BulkDataURI'];
	}
	const retrieve = record['00081190'];
	if (typeof retrieve === 'object' && retrieve !== null) {
		const element = retrieve as Record<string, unknown>;
		if (Array.isArray(element['Value'])) {
			const links = element['Value']
				.flatMap((item) =>
					typeof item === 'string' ? [mounted(item, mount)] : [],
				)
				.filter((item): item is string => item !== undefined);
			if (links.length > 0) element['Value'] = links;
			else delete element['Value'];
		}
	}
	return Object.entries(record).every(
		([key, child]) =>
			key === '00081190' || rewriteLinks(child, mount, depth + 1),
	);
}
