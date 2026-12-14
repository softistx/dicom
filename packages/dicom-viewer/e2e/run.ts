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

/** The preset select is the library's Select (Radix): open it, choose the option. */
async function pickPreset(page: Page, label: string): Promise<void> {
	await page.getByRole('combobox', { name: 'Window preset' }).click();
	await page.getByRole('option', { name: label, exact: true }).click();
}

const tool = (page: Page, name: string) =>
	page.getByRole('button', { name, exact: true });

/** Clicks a tool; on a phone the secondary ones sit behind the "More tools" button. */
async function press(page: Page, name: string): Promise<void> {
	if ((await tool(page, name).count()) === 0)
		await tool(page, 'More tools').click();
	await tool(page, name).click();
	await page
		.getByRole('dialog')
		.waitFor({ state: 'detached' })
		.catch(() => {});
}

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
	await press(page, 'Length');
	await drag(page, [0.3, 0.35], [0.62, 0.5]);
	await press(page, 'Ellipse');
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
	check(
		(await page.locator('.dv-count').count()) === 0,
		'one slice counter, on the image',
	);
	const before = await page.locator('.dv-overlay--tr').innerText();
	await page.keyboard.press('ArrowDown');
	await page.waitForFunction(
		(was) => document.querySelector('.dv-overlay--tr')?.textContent !== was,
		before,
	);
	check(true, 'ArrowDown scrolled the stack');
	await page.keyboard.press('Home');
	await page.waitForFunction(() =>
		/Image 1 \//.test(
			document.querySelector('.dv-overlay--tr')?.textContent ?? '',
		),
	);
	check(true, 'Home went to the first slice');
	await page.keyboard.press('End');
	await page.waitForFunction(() =>
		/Image 24 \//.test(
			document.querySelector('.dv-overlay--tr')?.textContent ?? '',
		),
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
	await pickPreset(page, 'Bone');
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
		const text = document.querySelector('.dv-overlay--tr')?.textContent ?? '';
		return !text.includes('Image 1 /');
	});
	await page.getByRole('button', { name: 'Pause' }).click();
	const stopped = await page.locator('.dv-overlay--tr').innerText();
	await page.waitForTimeout(400);
	check(
		(await page.locator('.dv-overlay--tr').innerText()) === stopped,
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
	// On-image value labels and the measures list.
	const onImage = (
		await page.locator('.dv-measure-label').allInnerTexts()
	).join(' ');
	check(
		/\d+(\.\d+)? mm/.test(onImage),
		`the length shows its value on the image ("${onImage.slice(0, 60)}")`,
	);
	check(/HU/.test(onImage), 'the ellipse shows its mean in HU on the image');
	await page.getByRole('tab', { name: /Measures/ }).click();
	const listed = await page.locator('.dv-measure-value').allInnerTexts();
	check(
		listed.length === 2 &&
			listed.some((text) => /mm/.test(text)) &&
			listed.some((text) => /HU/.test(text)),
		`the measures list shows both values (${listed.map((text) => text.trim()).join(' | ')})`,
	);
	await page.getByRole('tab', { name: /Series/ }).click();
	await tool(page, 'Clear measures').click();
	await page.waitForFunction(
		() =>
			(window as unknown as { measurementsSeen?: unknown[] }).measurementsSeen
				?.length === 0,
	);
	check(true, 'clearing the measures reported none');

	// Tooltips and pressed states on the toolbar.
	const unnamed = await page.$$eval('.dv-toolbar button', (buttons) =>
		buttons
			// The preset Select is a combobox named by its aria-label and its value.
			.filter((button) => button.getAttribute('role') !== 'combobox')
			.filter(
				(button) =>
					!(
						button.getAttribute('aria-label') ??
						button.textContent ??
						''
					).trim(),
			)
			.map((button) => button.outerHTML.slice(0, 80)),
	);
	check(
		unnamed.length === 0,
		`every toolbar button has a name (${unnamed.join(', ')})`,
	);
	for (const name of ['Scroll', 'MPR', 'Compare'])
		check(
			(await page
				.getByRole('button', { name, exact: true })
				.getAttribute('aria-pressed')) !== null,
			`${name} exposes aria-pressed`,
		);

	// MPR: three planes, linked by the crosshair.
	const counterOf = (nth: number) =>
		page.locator('.dv-screen').nth(nth).locator('.dv-overlay--tr');
	await tool(page, 'MPR').click();
	await page.waitForSelector('.dv-plane canvas', { timeout: 60_000 });
	await page.waitForFunction(
		() => document.querySelectorAll('.dv-plane canvas').length >= 3,
		undefined,
		{ timeout: 60_000 },
	);
	await page.waitForSelector('.dv-progress', {
		state: 'detached',
		timeout: 60_000,
	});
	check(
		(await page.locator('.dv-plane').count()) === 3,
		'MPR shows three planes',
	);
	check(
		(await tool(page, 'MPR').getAttribute('aria-pressed')) === 'true',
		'MPR is pressed',
	);
	const planeLabels = await page.locator('.dv-plane-label').allInnerTexts();
	check(
		['Axial', 'Coronal', 'Sagittal'].every((name) =>
			planeLabels.some((text) => text.startsWith(name)),
		),
		`the planes are labelled (${planeLabels.join(' | ')})`,
	);
	for (const name of ['axial', 'coronal', 'sagittal']) {
		const shot = await page
			.locator(`.dv-plane[data-plane="${name}"]`)
			.screenshot();
		check(
			shot.byteLength > 6_000,
			`the ${name} plane shows an image (${shot.byteLength} bytes)`,
		);
	}
	const axialBefore = await page.locator('.dv-plane-label').first().innerText();
	const coronal = await page
		.locator('.dv-plane[data-plane="coronal"]')
		.boundingBox();
	// The coronal image is only as tall as the volume's slices: click just above its centre.
	if (coronal)
		await page.mouse.click(
			coronal.x + coronal.width / 2,
			coronal.y + coronal.height / 2 - 14,
		);
	await page
		.waitForFunction(
			(was) => document.querySelector('.dv-plane-label')?.textContent !== was,
			axialBefore,
			{ timeout: 10_000 },
		)
		.then(
			() =>
				check(
					true,
					'a click on the coronal plane moved the axial slice (crosshair)',
				),
			() => {
				check(
					false,
					'a click on the coronal plane moved the axial slice (crosshair)',
				);
			},
		);
	await tool(page, 'MPR').click();
	await page.waitForSelector('.dv-plane', { state: 'detached' });
	await page.waitForFunction(
		() =>
			/Image \d+ \/ 24/.test(
				document.querySelector('.dv-overlay--tr')?.textContent ?? '',
			),
		undefined,
		{ timeout: 60_000 },
	);
	check(true, 'leaving MPR returns to the stack');

	// Compare with the prior: side by side, in step, toggleable.
	await tool(page, 'Compare').click();
	await page.waitForFunction(
		() =>
			document.querySelectorAll('.dv-pane').length === 2 &&
			/\/ 12$/.test(
				document
					.querySelectorAll('.dv-pane .dv-overlay--tr')[1]
					?.textContent?.trim() ?? '',
			),
		undefined,
		{ timeout: 60_000 },
	);
	check(true, 'the prior opens beside the current study (12 slices)');
	await page.waitForSelector('.dv-progress', {
		state: 'detached',
		timeout: 60_000,
	});
	await page.locator('.dv-pane .dv-canvas').first().focus();
	await page.keyboard.press('End');
	await page
		.waitForFunction(
			() =>
				/Image 12 \/ 12/.test(
					document.querySelectorAll('.dv-pane .dv-overlay--tr')[1]
						?.textContent ?? '',
				),
			undefined,
			{ timeout: 10_000 },
		)
		.then(
			() =>
				check(
					true,
					'scrolling the current study scrolled the prior to its end',
				),
			() =>
				check(
					false,
					'scrolling the current study scrolled the prior to its end',
				),
		);
	await pickPreset(page, 'Bone');
	await page
		.waitForFunction(
			() =>
				document
					.querySelectorAll('.dv-pane .dv-overlay--bl')[1]
					?.textContent?.includes('W 1800 L 400'),
			undefined,
			{ timeout: 10_000 },
		)
		.then(
			() => check(true, 'the window followed on the prior'),
			() => check(false, 'the window followed on the prior'),
		);
	await tool(page, 'Sync').click();
	check(
		(await tool(page, 'Sync').getAttribute('aria-pressed')) === 'false',
		'Sync toggles off',
	);
	await page.locator('.dv-pane .dv-canvas').first().focus();
	await page.keyboard.press('Home');
	await page.waitForTimeout(700);
	check(
		/Image 12 \/ 12/.test(await counterOf(1).innerText()),
		'with Sync off the prior stays where it was',
	);
	await tool(page, 'Sync').click();
	await tool(page, 'Compare').click();
	await page.waitForSelector('.dv-pane', { state: 'detached' });
	check(true, 'Compare toggles off');

	await page.waitForSelector('.dv-progress', {
		state: 'detached',
		timeout: 60_000,
	});
	await page.waitForTimeout(1000);
	const png = await page.locator('.dv-screen').screenshot();
	check(
		png.byteLength > 6_000,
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
		// Slice 16: the MPR layout, the comparison and the phone's folded panel.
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
					path: join(captures, `slice16-panel-folded-${width}-${mode}.png`),
				});
				const foldedPanel = page.locator('.dv-panel-toggle');
				const reopened =
					(await foldedPanel.isVisible()) &&
					!(await page.locator('.dv-panel-body').isVisible());
				if (reopened) await foldedPanel.click();
				await page.getByRole('tab', { name: /Measures/ }).click();
				await page.waitForTimeout(400);
				await page.screenshot({
					path: join(captures, `slice16-measures-${width}-${mode}.png`),
				});
				await page.getByRole('tab', { name: /Series/ }).click();
				if (reopened) {
					await page
						.getByRole('dialog')
						.getByRole('button', { name: 'Close' })
						.click();
					await page.getByRole('dialog').waitFor({ state: 'detached' });
				}
				await press(page, 'MPR');
				await page.waitForFunction(
					() => document.querySelectorAll('.dv-plane canvas').length >= 3,
					undefined,
					{ timeout: 60_000 },
				);
				await page.waitForSelector('.dv-progress', {
					state: 'detached',
					timeout: 60_000,
				});
				await page.waitForTimeout(800);
				await page.screenshot({
					path: join(captures, `slice16-mpr-${width}-${mode}.png`),
				});
				await press(page, 'MPR');
				await press(page, 'Compare');
				await page.waitForFunction(
					() =>
						document.querySelectorAll('.dv-pane').length === 2 &&
						/\/ 12$/.test(
							document
								.querySelectorAll('.dv-pane .dv-overlay--tr')[1]
								?.textContent?.trim() ?? '',
						),
					undefined,
					{ timeout: 60_000 },
				);
				await page.waitForSelector('.dv-progress', {
					state: 'detached',
					timeout: 60_000,
				});
				await page.waitForTimeout(500);
				for (const index of [0, 1]) {
					const pane = await page.locator('.dv-pane').nth(index).screenshot();
					check(
						pane.byteLength > 6_000,
						`compare pane ${index} shows an image after MPR (${pane.byteLength} bytes, ${width} ${mode})`,
					);
				}
				await page.screenshot({
					path: join(captures, `slice16-compare-${width}-${mode}.png`),
				});
			}
		}
		await page.setViewportSize({ width: 360, height: 780 });
		await page.goto(
			storyUrl(server.url, 'viewer-dicomviewer--default', 'light'),
		);
		await ready(page);
		const toggle = page.locator('.dv-panel-toggle');
		check(
			await toggle.isVisible(),
			'the panel folds into a disclosure on a phone',
		);
		check(
			!(await page.locator('.dv-panel-body').isVisible()),
			'the folded panel hides its lists',
		);
		await toggle.click();
		check(
			await page.getByRole('dialog').isVisible(),
			'the disclosure opens the panel in a sheet',
		);
		await page.screenshot({
			path: join(captures, 'slice16-panel-open-360-light.png'),
		});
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
				(await page
					.getByRole('combobox', { name: 'Window preset' })
					.count()) === 1,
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

	// Slice 17: key images returned to the host, the portal's read-only mode and the download.
	{
		const KEY_STORY = 'viewer-key-images--host-receives-key-images';
		const PORTAL_STORY = 'viewer-key-images--portal-read-only';
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto(storyUrl(server.url, KEY_STORY, 'light'));
		await ready(page);
		check(
			(await page.getByRole('button', { name: 'Download' }).count()) === 0,
			'no download action without onRequestDownload',
		);
		await tool(page, 'Length').click();
		await drag(page, [0.3, 0.35], [0.62, 0.5]);
		await tool(page, 'Scroll').click();
		await page.getByRole('button', { name: 'Mark as key image' }).click();
		await page.waitForSelector('[data-testid="key-image"]', {
			timeout: 15_000,
		});
		const refs = await page.getByTestId('key-image-refs').first().innerText();
		check(
			/^frame \d+, W \d+ L -?\d+, image\/png$/.test(refs),
			`the host received a key image with its frame, window and PNG ("${refs}")`,
		);
		const pixels = await page.evaluate(async () => {
			const img = document.querySelector<HTMLImageElement>(
				'[data-testid="key-image"]',
			);
			if (!img) return null;
			await img.decode();
			const canvas = document.createElement('canvas');
			canvas.width = img.naturalWidth;
			canvas.height = img.naturalHeight;
			const context = canvas.getContext('2d');
			if (!context) return null;
			context.drawImage(img, 0, 0);
			const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
			const seen = new Set<number>();
			for (let at = 0; at < data.length; at += 4 * 97)
				seen.add((data[at] ?? 0) >> 4);
			return { width: img.naturalWidth, shades: seen.size };
		});
		check(
			(pixels?.width ?? 0) > 100 && (pixels?.shades ?? 0) > 3,
			`the key image shows the rendered viewport (${JSON.stringify(pixels)})`,
		);
		check(
			(await page.getByRole('button', { name: 'Key image marked' }).count()) ===
				1,
			'the star shows the image as marked',
		);
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto(storyUrl(server.url, PORTAL_STORY, 'light'));
		await ready(page);
		check(
			(await tool(page, 'Length').count()) === 0 &&
				(await tool(page, 'Angle').count()) === 0 &&
				(await tool(page, 'Ellipse').count()) === 0 &&
				(await page.getByRole('button', { name: /key image/i }).count()) === 0,
			'the portal view hides every editing tool and the key image star',
		);
		check(
			(await tool(page, 'Zoom').count()) === 1 &&
				(await tool(page, 'Pan').count()) === 1 &&
				(await tool(page, 'Window').count()) === 1 &&
				(await tool(page, 'Play').count()) === 1,
			'the portal view keeps scroll, window, zoom, pan and cine',
		);
		await page.getByRole('button', { name: 'Download' }).click();
		await page.waitForFunction(
			() =>
				document.querySelector('[data-testid="download-asked"]')
					?.textContent === '1.2.826.0.1.3680043.8.498.10001',
			undefined,
			{ timeout: 8000 },
		);
		check(true, 'the download action asked the host for the study on screen');
		if (captures) {
			const badge = page.locator('.dv-badge--screen');
			for (const [flow, story] of [
				['key-image', KEY_STORY],
				['portal', PORTAL_STORY],
			] as const) {
				for (const [width, height] of [
					[1440, 900],
					[360, 780],
				] as const) {
					for (const mode of ['light', 'dark'] as const) {
						await page.setViewportSize({ width, height });
						await page.goto(storyUrl(server.url, story, mode));
						await ready(page);
						if (flow === 'key-image') {
							if (width === 1440 && mode === 'light')
								await page.screenshot({
									path: join(
										captures,
										'slice17-key-image-unmarked-1440-light.png',
									),
								});
							await page
								.getByRole('button', { name: 'Mark as key image' })
								.click();
							await page.waitForSelector('[data-testid="key-image"]', {
								timeout: 15_000,
							});
						} else if (width === 360) {
							check(
								await badge.isVisible(),
								`the read-only badge shows over the image on a phone (${mode})`,
							);
							const download = await page
								.getByRole('button', { name: 'Download' })
								.boundingBox();
							check(
								(download?.height ?? 0) >= 44 && (download?.width ?? 0) >= 44,
								`the download target is 44 px on a phone (${mode})`,
							);
						}
						await page.screenshot({
							path: join(captures, `slice17-${flow}-${width}-${mode}.png`),
							fullPage: true,
						});
					}
				}
			}
		}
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
