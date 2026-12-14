# The viewer

`@softistx/dicom-viewer` is one React component on Cornerstone3D, themed by `@softistx/material`. It reads through your BFF's relay with a ticket ([tickets](./tickets.md), [relay](./bff-relay.md)); it never talks to `dicom-server` or Orthanc.

The package page ([README](../packages/dicom-viewer/README.md)) has the copy-paste example, the props, the toolbar and the keyboard map. This guide covers the parts you wire around it.

## Install

The package is published with restricted access since it builds on the private `@softistx/material` (peer `>=3.435.1`). Installing needs a read token in your own `~/.npmrc` or CI secret; never commit one. Import `@softistx/dicom-viewer/styles.css` once after material's stylesheet, with Tailwind 4 and material's `@source` line in your build.

## Wire the three pieces

```tsx
// 1. A route of your BFF mints a ticket after YOUR access check and access log
export async function loader({ request, params }: LoaderFunctionArgs) {
	const user = await requireSession(request);
	await assertMayView(user, params.studyUid); // your rights and your log
	const { ticket, ticketId } = await dicom.createTicket({ /* see tickets.md */ });
	return { ticket, ticketId };
}

// 2. The relay route (bff-relay.md) serves /api/dicom/*

// 3. The page
<Suspense fallback={null}>
	<DicomViewer
		dicomWebRoot="/api/dicom"
		getTicket={async ({ reason, previous }) => {
			if (previous) await revokeOnYourSide(previous); // optional
			return (await fetch('/studies/…/ticket', { method: 'POST' })).json();
		}}
		studies={[{ studyInstanceUid: current, current: true, label: 'CT chest' }, ...priors]}
	/>
</Suspense>
```

`getTicket` returns `{ ticket, expiresAt? }` (a bare string works). It is called again once after a `401`, never in parallel. With `expiresAt` the viewer renews before expiry (`reason: 'expiring'`).

## Reading flow and hosts

- **Key images**: `onKeyImage({ studyInstanceUid, seriesInstanceUid, sopInstanceUid, frame, windowCenter?, windowWidth?, image })`. `image` is a PNG `Blob` of the viewport with annotations drawn in; attach it to your report. `windowCenter` and `windowWidth` are omitted when the viewport had no window (never zero). In MPR the image is the axial plane. **In comparison mode the capture is of the primary (current) pane only**, never the prior.
- **Read-only** (`readOnly`): scroll, window, zoom, pan, invert, cine and layout stay; measurement tools, the star and sending are hidden. Use it for a patient portal.
- **Download** (`onRequestDownload(studyUid)`): the host mints a `download` ticket and starts `GET /studies/{uid}/archive` through the relay; the viewer never mints tickets.
- **Measurements** (`onMeasurementsChange`): length (mm), angle (degrees), ROI mean and deviation (HU for CT).
- **MPR and compare** are on unless `readOnly` (`mpr`, `compare` override).

## Performance and HTJ2K

Frames arrive as HTJ2K when `dicom-server` has transcoded the study ([htj2k](./htj2k.md)), as stored otherwise; the viewer asks for HTJ2K first and renders progressively. WASM codecs and Cornerstone load in a lazy chunk only when the viewer first renders (`bun run bundle-check` in the viewer package proves the main bundle grows by a stub).

## Content-Security-Policy and bundler

Works under a nonce CSP with at most `script-src 'self' 'nonce-…' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; img-src 'self' blob:`. Wrap the app in material's `NonceProvider` so injected `<style>` elements carry the nonce. If your Vite setup resolves `events` to its browser shim, alias it to `events/events.js` (see [troubleshooting](./troubleshooting.md)). Icons need material's `IconSpritesProvider` with a served sprite sheet; `chrome="dark"` keeps the frame dark in a light page.

## Limits

- **One viewer per page.** Cornerstone's engine, tools and cache are process-wide; several studies go through `studies`, not several instances.
- Measurements are cleared when the series changes or the viewer unmounts.
- No 3D volume rendering yet (see the [roadmap](./roadmap.md)).
