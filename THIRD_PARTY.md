# Third-party licences

This repository's own code is MIT (see `LICENSE`). Orthanc and its plugins are never copied, patched or linked: they run as a separate container built `FROM` the official image and are reached over HTTP and DICOM only (see `AGENTS.md`).

The table is filled by slice 1, which checks each licence on the exact version pinned. Until then:

| Part | Licence | How it is used |
|---|---|---|
| Orthanc core | GPLv3 | Separate container, configuration only. To confirm on the pinned version. |
| Orthanc S3 object-storage plugin | AGPLv3 (mixed headers) | Shipped unmodified in the official image. To confirm. |
| Orthanc DICOMweb plugin | AGPLv3 | Unmodified, internal network only. To confirm. |
| Orthanc Worklists plugin | GPLv3 | Unmodified. To confirm. |
| Cornerstone3D (`@cornerstonejs/core`, `tools`, `dicom-image-loader`, `metadata`) | MIT | npm dependencies of the viewer (slice 14), loaded lazily. |
| vtk.js (`@kitware/vtk.js`, via Cornerstone3D) | BSD-3-Clause | Transitive dependency of Cornerstone3D rendering. |
| comlink | Apache-2.0 | Transitive dependency of the Cornerstone3D image loader (web workers). |
| `events` | MIT | Dev-only: browser alias for Node `events` in Storybook and the bundle check; consuming apps need it too. |
| Storybook, Vite, Playwright | MIT / Apache-2.0 | Dev tools of the viewer package only, never shipped. |
| OpenJPH / `@cornerstonejs/codec-openjph` | BSD-2-Clause / MIT | HTJ2K encoding and decoding (slices 8 and 14). |
| `@softistx/material` | Private | A peer of the viewer only; its icons are used at runtime and never copied here. |
