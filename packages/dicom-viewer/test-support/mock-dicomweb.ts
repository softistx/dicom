// biome-ignore-all lint/style/useNamingConvention: DICOM JSON keys (Value) and HTTP header names are fixed by the standards

/**
 * A mock DICOMweb relay for the viewer's story and checks.
 *
 * Everything is synthetic: a generated phantom (nested ellipses and a few round
 * "lesions"), encoded to HTJ2K (RPCL, lossless) with the OpenJPH encoder when the
 * server starts. No real patient data, no file on disk.
 *
 * Like the app's relay it wants the header `X-Dicom-Ticket` and answers 401 when the
 * ticket is missing or expired. The first ticket it issues is good for the series
 * lists and metadata but expires before the frames, so a viewer has to renew it.
 */
import openJphFactory from '@cornerstonejs/codec-openjph/wasmjs';

export const MOCK_ROOT = '/dicomweb';
/** Variant relays for the states stories: `/dicomweb-empty`, `-fail` (500) and `-slow` (never answers). */
export const CURRENT_STUDY = '1.2.826.0.1.3680043.8.498.10001';
export const PRIOR_STUDY = '1.2.826.0.1.3680043.8.498.10002';
export const CURRENT_SERIES = '1.2.826.0.1.3680043.8.498.10001.1';
export const PRIOR_SERIES = '1.2.826.0.1.3680043.8.498.10002.1';

const SIZE = 256;
const HTJ2K_RPCL = '1.2.840.10008.1.2.4.202';

interface SeriesSpec {
	study: string;
	uid: string;
	description: string;
	slices: number;
	seed: number;
}

const SERIES: SeriesSpec[] = [
	{
		study: CURRENT_STUDY,
		uid: CURRENT_SERIES,
		description: 'Synthetic phantom, axial',
		slices: 24,
		seed: 1,
	},
	{
		study: PRIOR_STUDY,
		uid: PRIOR_SERIES,
		description: 'Synthetic phantom, axial',
		slices: 12,
		seed: 2,
	},
];

type Tag = { vr: string; Value?: unknown[] };
type Instance = Record<string, Tag>;

const sopOf = (series: SeriesSpec, index: number) =>
	`${series.uid}.${index + 1}`;

function instanceJson(series: SeriesSpec, index: number): Instance {
	return {
		'00020010': { vr: 'UI', Value: [HTJ2K_RPCL] },
		'00080016': { vr: 'UI', Value: ['1.2.840.10008.5.1.4.1.1.2'] },
		'00080018': { vr: 'UI', Value: [sopOf(series, index)] },
		'00080060': { vr: 'CS', Value: ['CT'] },
		'0008103E': { vr: 'LO', Value: [series.description] },
		'0020000D': { vr: 'UI', Value: [series.study] },
		'0020000E': { vr: 'UI', Value: [series.uid] },
		'00200011': { vr: 'IS', Value: [1] },
		'00200013': { vr: 'IS', Value: [index + 1] },
		'00200032': { vr: 'DS', Value: [-128, -128, index * 5] },
		'00200037': { vr: 'DS', Value: [1, 0, 0, 0, 1, 0] },
		'00201209': { vr: 'IS', Value: [series.slices] },
		'00280002': { vr: 'US', Value: [1] },
		'00280004': { vr: 'CS', Value: ['MONOCHROME2'] },
		'00280010': { vr: 'US', Value: [SIZE] },
		'00280011': { vr: 'US', Value: [SIZE] },
		'00280030': { vr: 'DS', Value: [1, 1] },
		'00280100': { vr: 'US', Value: [16] },
		'00280101': { vr: 'US', Value: [16] },
		'00280102': { vr: 'US', Value: [15] },
		'00280103': { vr: 'US', Value: [0] },
		'00281050': { vr: 'DS', Value: [1000] },
		'00281051': { vr: 'DS', Value: [2000] },
		'00281052': { vr: 'DS', Value: [-1024] },
		'00281053': { vr: 'DS', Value: [1] },
		'00180050': { vr: 'DS', Value: [5] },
	};
}

/** A 16-bit slice: a skull-like ring, soft tissue and a round lesion that grows then shrinks. */
function phantom(series: SeriesSpec, index: number): Uint16Array {
	const pixels = new Uint16Array(SIZE * SIZE);
	const t = (index + 0.5) / series.slices;
	const body = Math.sin(Math.PI * t) ** 0.5;
	const lesion = Math.max(0, Math.sin(Math.PI * t) - 0.2) * 22;
	const lx = 150 + series.seed * 6;
	const ly = 112;
	for (let y = 0; y < SIZE; y += 1) {
		for (let x = 0; x < SIZE; x += 1) {
			const dx = (x - 128) / (104 * body + 8);
			const dy = (y - 128) / (88 * body + 8);
			const r = dx * dx + dy * dy;
			let hu = -1000;
			if (r < 1) hu = 40;
			if (r < 1 && r > 0.78) hu = 700;
			if (r < 0.3) hu = 25 + 20 * Math.sin(r * 30);
			const d2 = (x - lx) ** 2 + (y - ly) ** 2;
			if (d2 < lesion * lesion) hu = 110;
			pixels[y * SIZE + x] = hu + 1024;
		}
	}
	return pixels;
}

type Codec = Awaited<ReturnType<typeof openJphFactory>>;
let codec: Promise<Codec> | undefined;

async function encode(pixels: Uint16Array): Promise<Uint8Array> {
	codec ??= openJphFactory();
	const encoder = new (await codec).HTJ2KEncoder();
	const buffer = encoder.getDecodedBuffer({
		width: SIZE,
		height: SIZE,
		bitsPerSample: 16,
		componentCount: 1,
		isSigned: false,
		isUsingColorTransform: false,
	});
	buffer.set(new Uint8Array(pixels.buffer));
	encoder.setDecompositions(5);
	encoder.setQuality(true, 0);
	encoder.setProgressionOrder(2);
	encoder.encode();
	return new Uint8Array(encoder.getEncodedBuffer());
}

export interface MockStats {
	ticketsIssued: number;
	unauthorized: number;
	frames: number;
}

export interface MockOptions {
	/** The first ticket expires before the frames, as a real one would mid-session. */
	expireFirstTicket?: boolean;
	/** Milliseconds to wait before answering a frame, to see the progress bar. */
	frameDelayMs?: number;
}

export function createMockDicomWeb(options: MockOptions = {}) {
	const { expireFirstTicket = true, frameDelayMs = 0 } = options;
	let stats: MockStats = { ticketsIssued: 0, unauthorized: 0, frames: 0 };
	const frameTickets = new Set<string>();
	const metadataTickets = new Set<string>();
	const frameCache = new Map<string, Promise<Uint8Array>>();

	function frameBytes(series: SeriesSpec, index: number): Promise<Uint8Array> {
		const key = `${series.uid}/${index}`;
		let bytes = frameCache.get(key);
		if (!bytes) {
			bytes = encode(phantom(series, index));
			frameCache.set(key, bytes);
		}
		return bytes;
	}

	const json = (body: unknown, status = 200) =>
		new Response(JSON.stringify(body), {
			status,
			headers: {
				'Content-Type': 'application/dicom+json',
				'Cache-Control': 'no-store',
			},
		});

	function authorise(request: Request, frames: boolean): Response | null {
		const ticket = request.headers.get('X-Dicom-Ticket');
		const ok =
			ticket &&
			(frames ? frameTickets.has(ticket) : metadataTickets.has(ticket));
		if (ok) return null;
		stats.unauthorized += 1;
		return json({ error: 'ticket missing or expired' }, 401);
	}

	async function variant(url: URL, request: Request): Promise<Response | null> {
		const match = url.pathname.match(/^\/dicomweb-(empty|fail|slow)\//);
		if (!match) return null;
		if (match[1] === 'empty') return json([]);
		if (match[1] === 'fail') return json({ error: 'relay down' }, 500);
		// slow: the series list never answers, so the loading state stays on screen.
		await new Promise<void>((resolve) => {
			const timer = setTimeout(resolve, 120_000);
			request.signal.addEventListener('abort', () => {
				clearTimeout(timer);
				resolve();
			});
		});
		return json([]);
	}

	async function handle(request: Request): Promise<Response | null> {
		const url = new URL(request.url);
		const other = await variant(url, request);
		if (other) return other;
		if (!url.pathname.startsWith(MOCK_ROOT)) return null;
		const path = url.pathname.slice(MOCK_ROOT.length);

		if (path === '/__mock/ticket') {
			stats.ticketsIssued += 1;
			const ticket = `mock-ticket-${stats.ticketsIssued}`;
			metadataTickets.add(ticket);
			if (!(expireFirstTicket && stats.ticketsIssued === 1))
				frameTickets.add(ticket);
			return json({ ticket });
		}
		if (path === '/__mock/stats') return json(stats);
		if (path === '/__mock/reset') {
			stats = { ticketsIssued: 0, unauthorized: 0, frames: 0 };
			frameTickets.clear();
			metadataTickets.clear();
			return json(stats);
		}

		let match = path.match(/^\/studies\/([^/]+)\/series$/);
		if (match) {
			const denied = authorise(request, false);
			if (denied) return denied;
			const list = SERIES.filter((s) => s.study === match?.[1]);
			if (list.length === 0) return json({ error: 'not found' }, 404);
			return json(
				list.map((s) => ({
					'0020000D': { vr: 'UI', Value: [s.study] },
					'0020000E': { vr: 'UI', Value: [s.uid] },
					'00080060': { vr: 'CS', Value: ['CT'] },
					'0008103E': { vr: 'LO', Value: [s.description] },
					'00200011': { vr: 'IS', Value: [1] },
					'00201209': { vr: 'IS', Value: [s.slices] },
				})),
			);
		}

		match = path.match(/^\/studies\/([^/]+)\/series\/([^/]+)\/metadata$/);
		if (match) {
			const denied = authorise(request, false);
			if (denied) return denied;
			const series = SERIES.find(
				(s) => s.study === match?.[1] && s.uid === match?.[2],
			);
			if (!series) return json({ error: 'not found' }, 404);
			return json(
				Array.from({ length: series.slices }, (_, i) =>
					instanceJson(series, i),
				),
			);
		}

		match = path.match(
			/^\/studies\/([^/]+)\/series\/([^/]+)\/instances\/([^/]+)\/frames\/(\d+)$/,
		);
		if (match) {
			const denied = authorise(request, true);
			if (denied) return denied;
			const series = SERIES.find(
				(s) => s.study === match?.[1] && s.uid === match?.[2],
			);
			const index = series
				? Number(match[3]?.slice(series.uid.length + 1)) - 1
				: -1;
			if (!series || index < 0 || index >= series.slices)
				return json({ error: 'not found' }, 404);
			stats.frames += 1;
			if (frameDelayMs)
				await new Promise((resolve) => setTimeout(resolve, frameDelayMs));
			const body = await frameBytes(series, index);
			const boundary = 'dicom-mock-boundary';
			const head = new TextEncoder().encode(
				`--${boundary}\r\nContent-Type: application/octet-stream; transfer-syntax=${HTJ2K_RPCL}\r\n\r\n`,
			);
			const tail = new TextEncoder().encode(`\r\n--${boundary}--\r\n`);
			const out = new Uint8Array(head.length + body.length + tail.length);
			out.set(head, 0);
			out.set(body, head.length);
			out.set(tail, head.length + body.length);
			return new Response(out, {
				headers: {
					'Content-Type': `multipart/related; type="application/octet-stream"; boundary=${boundary}`,
					'Cache-Control': 'no-store',
				},
			});
		}
		return json({ error: 'not found' }, 404);
	}

	return { handle, getStats: () => ({ ...stats }) };
}
