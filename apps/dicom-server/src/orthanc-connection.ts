export interface OrthancOptions {
	readonly url: string;
	readonly user: string;
	readonly password: string;
	readonly timeoutMs: number;
	/** Replaced in specs. */
	readonly fetch?: typeof fetch;
}

/** What every call to Orthanc is made with. */
export interface OrthancConnection {
	readonly doFetch: typeof fetch;
	/** The base URL, without a trailing slash. */
	readonly base: string;
	readonly authorization: string;
	readonly timeoutMs: number;
}

export function orthancConnection(options: OrthancOptions): OrthancConnection {
	return {
		doFetch: options.fetch ?? fetch,
		base: options.url.replace(/\/+$/, ''),
		authorization: `Basic ${Buffer.from(`${options.user}:${options.password}`).toString('base64')}`,
		timeoutMs: options.timeoutMs,
	};
}
