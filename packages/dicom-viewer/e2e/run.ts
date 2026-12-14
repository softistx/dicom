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

/** Drags on the canvas between two points given as fractions of its box. */
async function drag(
	page: Page,
	from: [number, number],
	to: [number, number],
): Promise<void> {
	const box = await page.locator('.dv-canvas').boundingBox();
	if (!box) throw new Error('no canvas');
	const at = ([x, y]: [number, number]) =>
		[box.x + box.width * x, box.y + box.height * y] as const;
	const [x0, y0] = at(from);
	const [x1, y1] = at(to);
	await page.mouse.move(x0, y0);
	await page.mouse.down();
	// Cornerstone reads a press shorter than its click timeout as a click.
	await page.waitForTimeout(450);
	await page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 4 });
	await page.mouse.move(x1, y1, { steps: 4 });
	await page.waitForTimeout(150);
	await page.mouse.up();
}

const tool = (page: Page, name: string) =>
	page.getByRole('button', { name, exact: true });

const measurements = (page: Page) =>
	page.evaluate(
		() =>
			(
				window as unknown as {
					measurementsSeen?: { kind: string; value: number; unit: string }[];
				}
			).measurementsSeen ?? [],
	);

/** Draws a length and an ellipse so the captures show measurements. */
async function drawDemo(page: Page): Promise<void> {
	await tool(page, 'Length').click();
	await drag(page, [0.3, 0.35], [0.62, 0.5]);
	await tool(page, 'Ellipse').click();
	await drag(page, [0.4, 0.58], [0.6, 0.78]);
	await tool(page, 'Scroll').click();
	await page
		.waitForFunction(
			() =>
				(window as unknown as { measurementsSeen?: unknown[] }).measurementsSeen
					?.length === 2,
			undefined,
			{ timeout: 8000 },
		)
		.catch(async (error) => {
			console.error(
				'measurements seen:',
				JSON.stringify(await measurements(page)),
			);
			throw error;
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

	// Layout: the viewport fills the height the host gave the viewer.
	const screenBox = await page.locator('.dv-screen').boundingBox();
	const viewerBox = await page.locator('.dv').boundingBox();
	check(
		(screenBox?.height ?? 0) > 450 &&
			(viewerBox?.height ?? 0) - (screenBox?.height ?? 0) < 260,
		`the viewport fills the container (${Math.round(screenBox?.height ?? 0)} of ${Math.round(viewerBox?.height ?? 0)} px)`,
	);

	// Toolbar: a roving focus with one tab stop, moved by the arrow keys.
	check(
		(await page.getByRole('toolbar').count()) === 1,
		'one toolbar with its role',
	);
	const stops = await page
		.locator('.dv-toolbar [data-roving][tabindex="0"]')
		.count();
	check(stops === 1, `one tab stop in the toolbar (${stops})`);
	await tool(page, 'Scroll').focus();
	await page.keyboard.press('ArrowRight');
	check(
		(await page.evaluate(() =>
			document.activeElement?.getAttribute('aria-label'),
		)) === 'Window',
		'ArrowRight moves the toolbar focus',
	);
	const small = await page.locator('.dv-tool').first().boundingBox();
	check(
		(small?.height ?? 0) >= 36,
		'toolbar targets are at least 36 px on desktop',
	);

	// Windowing presets, invert, reset.
	await page.getByLabel('Window preset').selectOption('bone');
	await page.waitForFunction(() =>
		document
			.querySelector('.dv-overlay--bl')
			?.textContent?.includes('W 1800 L 400'),
	);
	check(true, 'the bone preset set W 1800 L 400');
	await tool(page, 'Invert').click();
	check(
		(await tool(page, 'Invert').getAttribute('aria-pressed')) === 'true',
		'invert is pressed',
	);
	await tool(page, 'Reset').click();
	await page.waitForFunction(
		() =>
			!document
				.querySelector('.dv-overlay--bl')
				?.textContent?.includes('W 1800'),
	);
	check(
		(await tool(page, 'Invert').getAttribute('aria-pressed')) === 'false',
		'reset restored the window and the polarity',
	);

	// Cine.
	await page.keyboard.press('Home');
	await page.getByRole('button', { name: 'Play' }).click();
	await page.waitForFunction(() => {
		const text = document.querySelector('.dv-count')?.textContent ?? '';
		return !text.startsWith('1 /');
	});
	await page.getByRole('button', { name: 'Pause' }).click();
	const stopped = await page.locator('.dv-count').innerText();
	await page.waitForTimeout(400);
	check(
		(await page.locator('.dv-count').innerText()) === stopped,
		'cine played, then paused',
	);

	// Zoom and pan keep working through the keyboard.
	await page.locator('.dv-canvas').focus();
	await page.keyboard.press('Alt+ArrowUp');
	await page.keyboard.press('Shift+ArrowLeft');
	check(true, 'zoom and pan keys ran');

	// Measurements reported to the host.
	await drawDemo(page);
	const reported = await measurements(page);
	const length = reported.find((item) => item.kind === 'length');
	const roi = reported.find((item) => item.kind === 'roi');
	check(
		length !== undefined && length.value > 0 && length.unit === 'mm',
		`a length is reported in mm (${length?.value.toFixed(1)} ${length?.unit})`,
	);
	check(
		roi !== undefined && Number.isFinite(roi.value),
		`an ellipse reports its mean (${roi?.value.toFixed(1)} ${roi?.unit})`,
	);
	await tool(page, 'Clear measures').click();
	await page.waitForFunction(
		() =>
			(window as unknown as { measurementsSeen?: unknown[] }).measurementsSeen
				?.length === 0,
	);
	check(true, 'clearing the measures reported none');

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
				await drawDemo(page);
				await page.screenshot({
					path: join(captures, `slice15-viewer-${width}-${mode}.png`),
				});
			}
		}
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto(
			storyUrl(server.url, 'viewer-dicomviewer--read-only', 'light'),
		);
		await ready(page);
		check(
			(await tool(page, 'Length').count()) === 0 &&
				(await page.getByRole('button', { name: /key image/i }).count()) === 0,
			'read-only hides the measures and the key image',
		);
		check(
			(await tool(page, 'Zoom').count()) === 1 &&
				(await page.getByLabel('Window preset').count()) === 1,
			'read-only keeps the viewing tools',
		);
		await page.screenshot({
			path: join(captures, 'slice15-viewer-1440-light-read-only.png'),
		});
		await page.setViewportSize({ width: 360, height: 780 });
		await page.goto(
			storyUrl(server.url, 'viewer-dicomviewer--read-only', 'dark'),
		);
		await ready(page);
		const phoneTool = await page.locator('.dv-tool').first().boundingBox();
		check(
			(phoneTool?.height ?? 0) >= 44,
			'toolbar targets are 44 px on a phone',
		);
		await page.screenshot({
			path: join(captures, 'slice15-viewer-360-dark-read-only.png'),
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
