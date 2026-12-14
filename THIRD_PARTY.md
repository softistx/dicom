# Third-party licences

This repository's own code is MIT (see `LICENSE`). Orthanc and its plugins are never copied, patched or linked: they run as a separate container built `FROM` the official image and are reached over HTTP and DICOM only (see `AGENTS.md`).

Orthanc is pinned as `orthancteam/orthanc:26.11.1` at the multi-arch index digest `sha256:25738bcd515926ac8d33cacf09729a410a32c0a65d6cb8e61bd86fce81a4cd30` (`orthanc/Dockerfile`). The versions below are the ones its startup log reports. Licences were read on 2026-12-14 from the upstream sources (the Orthanc team's GitHub mirrors, because orthanc.uclouvain.be did not answer) and, for the core, from `Orthanc --version` in the pinned image.

| Part (version in the pinned image) | Licence | Upstream source | How it is used |
|---|---|---|---|
| Orthanc core (the image's `Orthanc` binary) | GPL-3.0-or-later (the binary prints "Licensing GPLv3+") | https://github.com/orthanc-mirrors/orthanc/blob/master/COPYING | Separate container, configuration only. |
| Orthanc AWS S3 object-storage plugin (2.5.4) | AGPL-3.0 | https://github.com/orthanc-mirrors/orthanc-object-storage/blob/master/COPYING | Unmodified, from the official image; talks to MinIO. |
| Orthanc DICOMweb plugin (1.24) | AGPL-3.0 | https://github.com/orthanc-mirrors/orthanc-dicomweb/blob/master/COPYING | Unmodified, internal network only. |
| Orthanc Worklists plugin (1.0.0) | GPL-3.0-or-later, as the Orthanc core it is built from (no separate licence file found upstream) | https://github.com/orthanc-mirrors/orthanc/blob/master/COPYING | Unmodified. |
| Orthanc GDCM plugin (1.8) | GPL-3.0 | https://github.com/orthanc-mirrors/orthanc-gdcm/blob/master/COPYING | Enabled by the bundle's default (decodes images for previews). Unmodified. |
| Orthanc Explorer 2 | not used | | Disabled (`ORTHANC_EXPLORER_2_ENABLED=false`). |
| Orthanc builder (the image's startup scripts) | AGPL-3.0 | https://github.com/orthanc-server/orthanc-builder/blob/master/LICENSE.txt | The image's entrypoint; unmodified. |
| MinIO and its client (Chainguard images, local stack only) | AGPL-3.0 | https://github.com/minio/minio/blob/master/LICENSE | Dev and test object storage, a separate container. |
| DCMTK (the e2e test modality only) | BSD-3-Clause | https://github.com/DCMTK/dcmtk/blob/master/COPYRIGHT | `storescu` and `dump2dcm` in a test image; nothing ships. |
| Cornerstone3D (`@cornerstonejs/*`) | MIT | | An npm dependency of the viewer (slice 14). |
| OpenJPH (HTJ2K encoder, see below) | BSD-2-Clause | https://github.com/aous72/OpenJPH/blob/master/LICENSE | Built from a pinned tag in `dicom-server`'s image (slice 8). |
| `@cornerstonejs/codec-openjph` | MIT | | HTJ2K decoding in the viewer (slice 14). |
| `@softistx/material` | Private | | A peer of the viewer only; its icons are used at runtime and never copied here. |

The AGPL network clause applies to a modified plugin; none is modified. Our own code (MIT) reaches Orthanc over HTTP and DICOM only, never linking it.

## HTJ2K encoder

`dicom-server` encodes HTJ2K (transfer syntax `1.2.840.10008.1.2.4.201`) with **OpenJPH** (BSD-2-Clause), its `ojph_compress` built from a pinned release tag (0.33.0 at the time of writing) in the `dicom-server` image and run as a bounded subprocess; the DICOM encapsulation is written by `dicom-server`. It keeps its licence notice in the image. Other encoders considered: Kakadu (commercial, refused), OpenJPEG (no HTJ2K), Orthanc's GDCM (no HTJ2K encoder).
