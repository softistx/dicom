# @softistx/dicom-viewer

A React DICOM viewer on Cornerstone3D. Published with restricted access on npm, since it builds on a private package (`@softistx/material`, an optional peer used for theme tokens). Part of [softistx/dicom](https://github.com/softistx/dicom).

Status: foundation (stack viewport, scroll, HTJ2K, ticket renewal). Tools, windowing, cine, measurements, comparison, MPR and key images follow in later slices. See the [plan](../../docs/plan.md).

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
- `onKeyImage`, `onMeasurementsChange`, `onError`, `readOnly`, `header`, `messages`, `className`.

## Reading tools

An accessible toolbar (`role="toolbar"`, one tab stop, Left/Right/Home/End move inside it, 44 px targets on a phone) holds:

- Navigation: scroll, window/level, zoom, pan. The left button follows the selected tool; the wheel always scrolls, the right button zooms, the middle button pans.
- Measures: length, angle and an elliptical ROI (mean density), and a clear button. Every change is reported through `onMeasurementsChange` as `{ kind: 'length' | 'angle' | 'roi', value, unit, stdDev?, ... }`.
- Image: window presets in a select (CT only: lung, bone, brain, soft tissue, mediastinum, abdomen), invert and reset.
- Cine: the play button beside the slider plays the stack at 10 images per second and wraps around.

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

`readOnly` keeps the viewing tools (scroll, window/level, zoom, pan, presets, invert) and hides the measures, the key image and sending; a "Read only" badge shows in the viewport on a phone.

Measurements live in Cornerstone's process-wide annotation state, so they belong to the one viewer of the page and are cleared when the series changes or the viewer unmounts.

## One viewer per page

Mount one `DicomViewer` per page. Cornerstone3D's engine, its tool state and its image cache are process-wide, and the ticket session of a viewer is registered by its DICOMweb root, so two viewers on one page would share (and purge) one cache. Several studies go through `studies` and the priors list, not several instances.

## Theme

The viewer reads `@softistx/material` CSS variables with fallbacks (`--primary`, `--surface`, ...), so it follows the host's theme and dark mode. Import `@softistx/dicom-viewer/styles.css` once.

## Content-Security-Policy

Works under a nonce-based CSP with at most:

```
script-src 'self' 'nonce-...' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; img-src 'self' data: blob:
```

`'self'` is needed for the lazy chunks. The viewer injects no inline style: the Cornerstone fidelity indicator, which would, is turned off.

## Bundler note

vtk.js (a Cornerstone dependency) extends Node's `events`. In a browser build alias it to the npm package: with Vite, `resolve.alias: { events: 'events/events.js' }` and `bun add events`.

## Develop

`bun run storybook` shows a synthetic study (generated at run time from a mock DICOMweb server; no patient data). `bun run e2e` runs it under the strict CSP in Chromium, with a ticket that expires.
