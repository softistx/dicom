/** A measurement value drawn over the image, in CSS pixels from the canvas's top-left corner. */
export interface CaptureLabel {
	text: string;
	x: number;
	y: number;
}

function loadImage(url: string): Promise<HTMLImageElement> {
	return new Promise((resolve, reject) => {
		const image = new Image();
		image.onload = () => resolve(image);
		image.onerror = () =>
			reject(new Error('The annotations could not be drawn'));
		image.src = url;
	});
}

function toBlob(canvas: HTMLCanvasElement): Promise<Blob> {
	return new Promise((resolve, reject) => {
		canvas.toBlob(
			(blob) =>
				blob
					? resolve(blob)
					: reject(new Error('The image could not be encoded')),
			'image/png',
		);
	});
}

/**
 * Flattens what the reader sees into one PNG: the rendered viewport, then the
 * annotation layer (an SVG over the canvas), then the measurement values (HTML over it).
 */
export async function captureViewport(
	source: HTMLCanvasElement,
	annotations: SVGSVGElement | null,
	labels: readonly CaptureLabel[],
): Promise<Blob> {
	const out = document.createElement('canvas');
	out.width = source.width;
	out.height = source.height;
	const context = out.getContext('2d');
	if (!context) throw new Error('The image could not be drawn');
	context.drawImage(source, 0, 0);

	const cssWidth = source.clientWidth || source.width;
	const scale = source.width / cssWidth;

	if (annotations) {
		const clone = annotations.cloneNode(true) as SVGSVGElement;
		clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
		clone.setAttribute('width', String(cssWidth));
		clone.setAttribute('height', String(source.clientHeight || source.height));
		const url = URL.createObjectURL(
			new Blob([new XMLSerializer().serializeToString(clone)], {
				type: 'image/svg+xml',
			}),
		);
		try {
			const layer = await loadImage(url);
			context.drawImage(layer, 0, 0, out.width, out.height);
		} finally {
			URL.revokeObjectURL(url);
		}
	}

	context.font = `${Math.round(13 * scale)}px system-ui, sans-serif`;
	context.textBaseline = 'top';
	for (const label of labels) {
		const x = label.x * scale;
		const y = label.y * scale;
		const width = context.measureText(label.text).width;
		context.fillStyle = 'rgba(0, 0, 0, 0.65)';
		context.fillRect(
			x - 3 * scale,
			y - 2 * scale,
			width + 6 * scale,
			18 * scale,
		);
		context.fillStyle = '#ffffff';
		context.fillText(label.text, x, y);
	}
	return toBlob(out);
}

/** Renders the viewport again, then captures it with its annotation layer. */
export function captureRendered(
	viewport: { render(): void; getCanvas(): HTMLCanvasElement },
	element: HTMLElement,
	labels: readonly CaptureLabel[],
): Promise<Blob> {
	viewport.render();
	return captureViewport(
		viewport.getCanvas(),
		element.querySelector<SVGSVGElement>('svg.svg-layer'),
		labels,
	);
}
