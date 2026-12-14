# Third-party licences

This repository's own code is MIT (see `LICENSE`). Orthanc and its plugins are never copied, patched or linked: they run as a separate container built `FROM` the official image and are reached over HTTP and DICOM only (see `AGENTS.md`).

The table is filled by slice 1, which checks each licence on the exact version pinned. Until then:

| Part | Licence | How it is used |
|---|---|---|
| Orthanc core | GPLv3 | Separate container, configuration only. To confirm on the pinned version. |
| Orthanc S3 object-storage plugin | AGPLv3 (mixed headers) | Shipped unmodified in the official image. To confirm. |
| Orthanc DICOMweb plugin | AGPLv3 | Unmodified, internal network only. To confirm. |
| Orthanc Worklists plugin | GPLv3 | Unmodified. To confirm. |
| Cornerstone3D (`@cornerstonejs/*`) | MIT | An npm dependency of the viewer (slice 14). |
| OpenJPH / `@cornerstonejs/codec-openjph` | BSD-2-Clause / MIT | HTJ2K encoding and decoding (slices 8 and 14). |
| `@softistx/material` | Private | A peer of the viewer only; its icons are used at runtime and never copied here. |
