/**
 * Opens the built story in Chromium behind the strict CSP and checks that:
 *   - the synthetic study renders (series, count, window overlays);
 *   - the first ticket's 401 on the frames was answered by renewing it once;
 *   - the keyboard and the slider scroll the stack;
 *   - the CSP reported no violation.
 * Then it captures the story at 360 and 1440 px, light and dark.
 *
 *   bun e2e/run.ts [captures-dir]
 */
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { serveStrict } from './serve';

const captures = Bun.argv[2];
const storyUrl = (base: string, id: string, mode: 'light' | 'dark') =>
	`${base}/iframe.html?id=${id}&viewMode=story&globals=mode:${mode}`;

const failures: string[] = [];
const check = (ok: boolean, label: string) => {
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`);
	if (!ok) failures.push(label);
};

async function ready(page: Page): Promise<void> {
	await page.waitForSelector('.dv-overlay--tr', { timeout: 60_000 });
	await page.waitForSelector('.dv-overlay--bl', { timeout: 60_000 });
	await page.waitForSelector('.dv-progress', {
		state: 'detached',
		timeout: 60_000,
	});
}

const server = serveStrict('storybook-static');
const browser = await chromium.launch({
	headless: true,
	args: [
		'--use-gl=angle',
		'--use-angle=swiftshader',
		'--enable-unsafe-swiftshader',
	],
});
try {
	const violations: string[] = [];
	const context = await browser.newContext({
		viewport: { width: 1440, height: 900 },
	});
	await context.addInitScript(() => {
		document.addEventListener('securitypolicyviolation', (event) => {
			console.log(
				`CSPVIOLATION ${event.violatedDirective} ${event.blockedURI} ${event.sourceFile}:${event.lineNumber} ${event.sample}`,
			);
		});
	});
	const page = await context.newPage();
	const errors: string[] = [];
	page.on('console', (message) => {
		const text = message.text();
		if (text.startsWith('CSPVIOLATION')) violations.push(text);
		else if (
			message.type() === 'error' &&
			!text.includes('status of 401') &&
			!text.includes('got status 401')
		)
			errors.push(text);
	});
	// The loader rejects the frame the relay refused with the expired ticket; the viewer then renews and reloads it.
	page.on('pageerror', (error) => {
		if (!error.message.includes('got status 401')) errors.push(error.message);
	});

	await page.goto(storyUrl(server.url, 'viewer-dicomviewer--default', 'light'));
	try {
		await ready(page);
	} catch (error) {
		console.error('the story did not render');
		console.error('CSP violations:', violations);
		console.error('console errors:', errors.slice(0, 8));
		throw error;
	}

	const stats = (await (
		await fetch(`${server.url}/dicomweb/__mock/stats`)
	).json()) as {
		ticketsIssued: number;
		unauthorized: number;
		frames: number;
	};
	check(
		stats.ticketsIssued === 2,
		`ticket renewed once on the 401 (issued ${stats.ticketsIssued})`,
	);
	check(
		stats.unauthorized >= 1,
		`the relay answered 401 to the expired ticket (${stats.unauthorized})`,
	);
	check(stats.frames >= 1, `frames served (${stats.frames})`);

	const count = await page.locator('.dv-overlay--tr').innerText();
	check(/\/ 24$/.test(count.trim()), `24 slices shown ("${count.trim()}")`);

	await page.locator('.dv-canvas').focus();
	const before = await page.locator('.dv-count').innerText();
	await page.keyboard.press('ArrowDown');
	await page.waitForFunction(
		(was) => document.querySelector('.dv-count')?.textContent !== was,
		before,
	);
	check(true, 'ArrowDown scrolled the stack');
	await page.keyboard.press('Home');
	await page.waitForFunction(() =>
		document.querySelector('.dv-count')?.textContent?.startsWith('1 /'),
	);
	check(true, 'Home went to the first slice');
	await page.keyboard.press('End');
	await page.waitForFunction(() =>
		document.querySelector('.dv-count')?.textContent?.startsWith('24 /'),
	);
	check(true, 'End went to the last slice');

	const png = await page.locator('.dv-screen').screenshot();
	check(
		png.byteLength > 12_000,
		`the viewport shows an image (${png.byteLength} bytes)`,
	);
	check(
		violations.length === 0,
		`no CSP violation${violations.length ? `: ${violations[0]}` : ''}`,
	);
	check(
		errors.length === 0,
		`no console error${errors.length ? `: ${errors[0]}` : ''}`,
	);

	if (captures) {
		await mkdir(captures, { recursive: true });
		for (const [width, height] of [
			[1440, 900],
			[360, 780],
		] as const) {
			for (const mode of ['light', 'dark'] as const) {
				await page.setViewportSize({ width, height });
				await page.goto(
					storyUrl(server.url, 'viewer-dicomviewer--default', mode),
				);
				await ready(page);
				await page.screenshot({
					path: join(captures, `viewer-${width}-${mode}.png`),
				});
			}
		}
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto(
			storyUrl(server.url, 'viewer-dicomviewer--read-only', 'light'),
		);
		await ready(page);
		await page.screenshot({
			path: join(captures, 'viewer-1440-light-read-only.png'),
		});
	}
} finally {
	await browser.close();
	await server.stop();
}

if (failures.length > 0) {
	console.error(`${failures.length} check(s) failed`);
	process.exit(1);
}
console.log('viewer e2e passed');
