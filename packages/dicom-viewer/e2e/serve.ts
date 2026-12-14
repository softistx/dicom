/**
 * Serves a built Storybook the way a strict app would: a fresh nonce per page,
 * a Content-Security-Policy with at most `'wasm-unsafe-eval'` for scripts, same-origin
 * workers, and the mock DICOMweb relay under `/dicomweb`.
 */
import { join, normalize } from 'node:path';
import { createMockDicomWeb } from '../test-support/mock-dicomweb';

export function cspFor(nonce: string): string {
	return [
		"default-src 'none'",
		`script-src 'self' 'nonce-${nonce}' 'wasm-unsafe-eval'`,
		`style-src 'self' 'nonce-${nonce}'`,
		"img-src 'self' data: blob:",
		"font-src 'self' data:",
		"connect-src 'self'",
		"worker-src 'self'",
		"frame-src 'self'",
		"base-uri 'none'",
		"form-action 'none'",
	].join('; ');
}

export interface StrictServer {
	url: string;
	stop(): Promise<void>;
}

export function serveStrict(directory: string, port = 0): StrictServer {
	const mock = createMockDicomWeb({ expireFirstTicket: true });
	const server = Bun.serve({
		port,
		hostname: '127.0.0.1',
		async fetch(request) {
			const mocked = await mock.handle(request);
			if (mocked) return mocked;

			const url = new URL(request.url);
			const path = normalize(decodeURIComponent(url.pathname)).replace(
				/^(\.\.[/\\])+/,
				'',
			);
			const file = Bun.file(
				join(directory, path === '/' ? 'index.html' : path),
			);
			if (!(await file.exists()))
				return new Response('not found', { status: 404 });

			if (file.type.startsWith('text/html')) {
				const nonce = btoa(crypto.randomUUID()).replace(/=+$/, '');
				const html = (await file.text())
					.replace(/<script(?![^>]*\bnonce=)/g, `<script nonce="${nonce}"`)
					.replace(/<style(?![^>]*\bnonce=)/g, `<style nonce="${nonce}"`);
				return new Response(html, {
					headers: {
						'Content-Type': 'text/html; charset=utf-8',
						'Content-Security-Policy': cspFor(nonce),
						'Cache-Control': 'no-store',
					},
				});
			}
			return new Response(file, { headers: { 'Cache-Control': 'no-store' } });
		},
	});
	return {
		url: `http://127.0.0.1:${server.port}`,
		stop: async () => void (await server.stop(true)),
	};
}

if (import.meta.main) {
	const directory = Bun.argv[2] ?? 'storybook-static';
	const { url } = serveStrict(directory, Number(Bun.argv[3] ?? 6017));
	console.log(`strict server on ${url}`);
}
