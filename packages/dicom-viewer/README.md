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

Scroll: mouse wheel, the slider, arrow keys, Home and End. No single printable key is bound, and never `/`.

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
