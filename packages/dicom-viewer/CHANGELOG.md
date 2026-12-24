# @softistx/dicom-viewer

## 1.1.2

### Patch Changes

- [#72](https://github.com/softistx/dicom/pull/72) [`d806145`](https://github.com/softistx/dicom/commit/d806145370d1176f4e445daaace19f597ffe526a) Thanks [@SteveGT96](https://github.com/SteveGT96)! - The stylesheet no longer triggers `@softistx/material`'s development warnings about the deprecated `--nxgt-skeleton-bg` and `--nxgt-state-desc-color` tokens. The dark chrome sets `--skeleton-bg` and `--state-desc-color`, and keeps the old names only as aliases of the new ones, for material 3.x.

## 1.1.1

### Patch Changes

- [#68](https://github.com/softistx/dicom/pull/68) [`b040e80`](https://github.com/softistx/dicom/commit/b040e80be540a6e52e55659a2d2be4ba66fd42c9) Thanks [@SteveGT96](https://github.com/SteveGT96)! - Bump Cornerstone to 5.29.8 and the OpenJPH codec to 2.4.12.

- [#69](https://github.com/softistx/dicom/pull/69) [`116ed17`](https://github.com/softistx/dicom/commit/116ed178286cd411a0501239b5f42bc6f226e28c) Thanks [@SteveGT96](https://github.com/SteveGT96)! - Support `@softistx/material` 4 (the peer range is now `^3.437.0 || ^4.0.0`) and set the `--skeleton-bg` and `--state-desc-color` tokens that 4.6 reads (the legacy `--nxgt-` names stay for 3.x).

## 1.1.0

### Minor Changes

- [#59](https://github.com/softistx/dicom/pull/59) [`117058b`](https://github.com/softistx/dicom/commit/117058bf72563e2f3d92d7e9fbe49ee745e836b6) Thanks [@SteveGT96](https://github.com/SteveGT96)! - Remaster the viewer UI on `@softistx/material` 3.437.0 (the new peer floor): a docked Toolbar with a "More tools" overflow, ListTile rows, Badge, EmptyState, ErrorState and Skeleton states, material icons (mount `IconSpritesProvider` with served sprites; see the README). On a phone the image takes the screen: a chip on the image opens the studies in a sheet and the slice slider is a thin bar under the image. New optional `chrome="dark"` prop and `moreTools` message. The public props and events are otherwise unchanged. `img-src` no longer needs `data:`. Key images are a fourth panel tab ("Image N" rows) instead of a stacked section; new messages `emptyTitle`, `unavailableDescription`, `keyImages`, `noKeyImages`.

## 1.0.0

### Major Changes

- [#46](https://github.com/softistx/dicom/pull/46) [`b7da2de`](https://github.com/softistx/dicom/commit/b7da2de57d07d44a1a12f9c52aad14338b6a7568) Thanks [@SteveGT96](https://github.com/SteveGT96)! - 1.0: the first stable release. A lazy-loaded viewer with stack scroll, cine, windowing, measurements, MPR, prior comparison, key images and a read-only mode. A key image omits `windowCenter` and `windowWidth` when the viewport had no window, instead of reporting 0.

### Minor Changes

- [#46](https://github.com/softistx/dicom/pull/46) [`b7da2de`](https://github.com/softistx/dicom/commit/b7da2de57d07d44a1a12f9c52aad14338b6a7568) Thanks [@SteveGT96](https://github.com/SteveGT96)! - Add the reading tools: cine, CT window presets, zoom and pan, length, angle and ROI measurements reported through `onMeasurementsChange`, an accessible roving toolbar, touch gestures, a read-only mode and a viewport that fills its container. Split the viewer into hooks and components.

- [#46](https://github.com/softistx/dicom/pull/46) [`b7da2de`](https://github.com/softistx/dicom/commit/b7da2de57d07d44a1a12f9c52aad14338b6a7568) Thanks [@SteveGT96](https://github.com/SteveGT96)! - Add the lazy Cornerstone3D viewer foundation: one `DicomViewer` component with a stack viewport, scroll, progressive HTJ2K, ticket renewal on a 401, material theme tokens and a strict-CSP-safe setup.

- [#46](https://github.com/softistx/dicom/pull/46) [`b7da2de`](https://github.com/softistx/dicom/commit/b7da2de57d07d44a1a12f9c52aad14338b6a7568) Thanks [@SteveGT96](https://github.com/SteveGT96)! - Key images and read-only mode. `onKeyImage` now receives the key image's window (`windowCenter`, `windowWidth`) and `image`, a PNG `Blob` of the rendered viewport with its annotations. New `onRequestDownload(studyInstanceUid)` shows a Download action that hands the study to the host, which mints the `download` ticket. `readOnly` hides every editing tool and the key-image star; a read-only badge shows over the image on a phone. `KeyImage` gains required fields, so a host typing its own handler must accept them. New messages: `keyImageFailed`, `download`, `downloadFailed`.

- [#46](https://github.com/softistx/dicom/pull/46) [`b7da2de`](https://github.com/softistx/dicom/commit/b7da2de57d07d44a1a12f9c52aad14338b6a7568) Thanks [@SteveGT96](https://github.com/SteveGT96)! - Add MPR (axial, coronal and sagittal planes with a linked crosshair) for CT and MR volumes, and side-by-side comparison with a prior study with synchronised scroll and windowing. On-image measurement labels and a compact measures list. `@softistx/material` is now a required peer: mount its `NonceProvider` under a strict CSP, and add `@source` for it in your Tailwind 4 stylesheet.

### Patch Changes

- [#46](https://github.com/softistx/dicom/pull/46) [`b7da2de`](https://github.com/softistx/dicom/commit/b7da2de57d07d44a1a12f9c52aad14338b6a7568) Thanks [@SteveGT96](https://github.com/SteveGT96)! - Scaffold the packages: empty shells, nothing to use yet.
