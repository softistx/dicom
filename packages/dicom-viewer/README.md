# @softistx/dicom-viewer

A React DICOM viewer on Cornerstone3D. Published with restricted access on npm, since it builds on a private package (`@softistx/material`, a required peer `>=3.437.0`: the toolbar, the series panel, the states and the badges are material components). Part of [softistx/dicom](https://github.com/softistx/dicom).

Stack viewport, tools, windowing, cine, measurements, MPR and comparison with priors, key images, read-only mode and the download action. Guides: [viewer](https://github.com/softistx/dicom/blob/main/docs/viewer.md), [tickets](https://github.com/softistx/dicom/blob/main/docs/tickets.md), [BFF relay](https://github.com/softistx/dicom/blob/main/docs/bff-relay.md) and [troubleshooting](https://github.com/softistx/dicom/blob/main/docs/troubleshooting.md).

## Use

```tsx
import { Suspense } from 'react';
import { DicomViewer } from '@softistx/dicom-viewer';
import '@softistx/dicom-viewer/styles.css';

<Suspense fallback={null}>
  <DicomViewer
    dicomWebRoot="/api/dicomweb"
    getTicket={async ({ reason, previous }) => fetchTicketFromYourBff()}
    studies={[{ studyInstanceUid: '1.2.3', current: true }]}
    onKeyImage={(keyImage) => save(keyImage)}
  />
</Suspense>
```

`DicomViewer` is a `React.lazy` component. Cornerstone3D, vtk.js and the WASM codecs are in a separate chunk fetched when it first renders, so a consuming page's main bundle grows by a stub only (`bun run bundle-check` proves it).

- `dicomWebRoot`: the DICOMweb root, the app's relay route (same origin).
- `getTicket({ reason, previous })`: returns `{ ticket, expiresAt? }`. `reason` is `initial`, `expiring` or `rejected`. It is called again after a 401, once per rejected ticket (concurrent calls are shared), and its value goes in the `X-Dicom-Ticket` header of every request.
- `studies`: the current study plus priors.
- `onKeyImage`, `onRequestDownload`, `onMeasurementsChange`, `onError`, `readOnly`, `mpr`, `compare`, `header`, `messages`, `className`.

## Reading tools

Material's docked `Toolbar` (`role="toolbar"`, one tab stop, Left/Right/Home/End move inside it) holds the tools; what does not fit folds into a "More tools" menu. Targets are 40 px on a phone (48 px on a coarse pointer):

- Navigation: scroll, window/level, zoom, pan. The left button follows the selected tool; the wheel always scrolls, the right button zooms, the middle button pans.
- Measures: length, angle and an elliptical ROI (mean density), and a clear button. Every change is reported through `onMeasurementsChange` as `{ kind: 'length' | 'angle' | 'roi', value, unit, stdDev?, ... }`.
- Image: window presets in a menu (CT only: lung, bone, brain, soft tissue, mediastinum, abdomen), invert (a toggle) and reset.
- Cine: the play button plays the stack at 10 images per second and wraps around. The slice slider is a thin bar on the image's bottom edge.

On a phone the image takes the screen: the study panel is replaced by a chip on the image (series name and a chevron) that opens the studies in a bottom sheet, and the toolbar is docked under the image.

Touch: one finger follows the selected tool, two fingers pinch to zoom and drag to pan.

Keyboard (only arrows, paging keys, Enter, Escape and modifier combinations; no printable key, never `/`):

| Keys | Action |
| --- | --- |
| Up, Down, PageUp, PageDown, Home, End | scroll the stack |
| Enter, Escape | play or pause the cine, stop it |
| Shift + arrows | pan |
| Alt + Up, Alt + Down | zoom |
| Alt + Left, Alt + Right | window width |
| Alt + Shift + Up, Alt + Shift + Down | window centre |

## Key images, read-only and download

```tsx
<DicomViewer
  /* … */
  onKeyImage={async ({ image, ...references }) => {
    // image: a PNG Blob of the viewport as seen, annotations included
    await attachToReport(references, image);
  }}
  readOnly={isPatientPortal}
  onRequestDownload={async (studyInstanceUid) => {
    // your BFF mints a `download` ticket (the viewer never does) and starts the archive download
    window.location.assign(await downloadUrlFor(studyInstanceUid));
  }}
/>
```

- **Key image**: the star under the image (in the slider row) marks the slice on screen. `onKeyImage` receives `{ studyInstanceUid, seriesInstanceUid, sopInstanceUid, frame, windowCenter, windowWidth, image }`: `frame` is 1-based inside the instance, `windowCenter` and `windowWidth` are the window the reader saw (both omitted when the viewport had none, never 0), and `image` is an `image/png` `Blob` of the rendered viewport with its measurements and their values drawn in. In an MPR layout the image is the axial plane; in comparison mode it is the primary (current) pane only, never the prior. Without `onKeyImage` no star is shown.
- **`readOnly`** keeps the viewing tools (scroll, window/level, presets, zoom, pan, invert, cine, layout) and hides the measures, the star and sending. MPR and comparison stay off unless the host sets `mpr` / `compare`. A "Read-only" badge shows in the toolbar, and over the image on a phone.
- **Download**: a filled "Download" button ends the toolbar (an icon alone in a narrow viewer) when the host passes `onRequestDownload(studyInstanceUid)`. The host asks its server for a `download` ticket and starts the archive download; the viewer never mints tickets and holds no archive. The button is busy until the promise settles, and a rejection reaches `onError`. It works in read-only mode too, since it changes nothing.

Measurements live in Cornerstone's process-wide annotation state, so they belong to the one viewer of the page and are cleared when the series changes or the viewer unmounts.

## MPR and comparison

- **MPR** (CT and MR volumes): the layout switch shows the axial, coronal and sagittal planes of the series. The three planes are linked by a crosshair (click or drag on a plane to move the other two), share the window/level, and scroll with the wheel. The volume loads through the same ticketed DICOMweb root; a progress bar shows while it fills. The `mpr` prop is on unless `readOnly`.
- **Compare**: pick a prior in the series and priors panel and the viewer shows it beside the current study. Scroll and windowing are synchronised by default; the sync toggle turns them independent. The `compare` prop is on unless `readOnly`.
- Measurements show their value on the image and in a compact list under the toolbar.
- On a phone the series and priors panel opens in a bottom sheet from one bar, and the measures, modes and image tools sit behind a "More tools" sheet, so the image keeps the screen (new `moreTools` message).

Both modes are checked in the Storybook e2e under the strict CSP.

## One viewer per page

Mount one `DicomViewer` per page. Cornerstone3D's engine, its tool state and its image cache are process-wide, and the ticket session of a viewer is registered by its DICOMweb root, so two viewers on one page would share (and purge) one cache. Several studies go through `studies` and the priors list, not several instances.

## Icons

Icons are material's `<Icon name>`. Mount the app (and Storybook) under `IconSpritesProvider` with a sprite sheet served from your origin, either the Free edition (`edition="free"`, from `@fortawesome/fontawesome-free/sprites`) or a licensed one: without sprites the icons render empty. The viewer ships no icon file. The repository's `bun run verify:no-pro-icons` keeps licensed assets out of the package.

## Theme

The viewer reads `@softistx/material` CSS variables with fallbacks (`--primary`, `--surface`, ...), so it follows the host's theme and dark mode. Import `@softistx/dicom-viewer/styles.css` once, after `@softistx/material/styles.css` (material's stylesheet needs Tailwind 4 and its `@source "../node_modules/@softistx/material/"` line in the host's build, or its components render unstyled).

## Content-Security-Policy

Works under a nonce-based CSP with at most:

```
script-src 'self' 'nonce-...' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; img-src 'self' blob:
```

`'self'` is needed for the lazy chunks. Material's Select and ScrollArea inject a `<style>` element: wrap the app in material's `NonceProvider` so it carries the nonce (`style-src 'self' 'nonce-...'`). The viewer injects no inline style: the Cornerstone fidelity indicator, which would, is turned off.

## Dark frame in a light page

`chrome="dark"` scopes the viewer's frame (toolbar, panel, sheets) to dark whatever the host theme is, for a reading room. Material's "More tools" menu is portaled by material and keeps the host theme.

## Bundler note

vtk.js (a Cornerstone dependency) extends Node's `events`. The viewer depends on the `events` package, and a plain Vite build of the repository's fixture (`bun run bundle-check` without the alias) resolves it. Some consumer setups (a dev server with pre-bundling, a hoisting that hides the package) still resolve the bare `events` to Vite's browser shim and fail at runtime on `EventEmitter`. If that is your case, alias it to the npm package: `resolve.alias: { events: 'events/events.js' }`. See [troubleshooting](https://github.com/softistx/dicom/blob/main/docs/troubleshooting.md#the-viewer-fails-on-eventemitter-in-a-vite-app).

## Develop

`bun run storybook` shows a synthetic study (generated at run time from a mock DICOMweb server; no patient data). `bun run build-storybook` then `bun run e2e` runs it under the strict CSP in Chromium, with a ticket that expires.
