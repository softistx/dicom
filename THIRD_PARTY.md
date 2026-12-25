# Third-party licences

This repository's own code is MIT (see `LICENSE`). Orthanc and its plugins are never copied, patched or linked: they run as a separate container built `FROM` the official image and are reached over HTTP and DICOM only (see `AGENTS.md`).

Orthanc is pinned as `orthancteam/orthanc:26.12.0` at the multi-arch index digest `sha256:50c85939a9b4f5755d09f298e54cba420ec208cd21a5d95e1cb8adc76f181d86` (`orthanc/Dockerfile`). The versions below are the ones its startup log reports. Licences were read on 2026-12-14 from the upstream sources (the Orthanc team's GitHub mirrors, because orthanc.uclouvain.be did not answer) and, for the core, from `Orthanc --version` in the image pinned then. The versions were read again on 2026-12-25 for 26.12.0 (only the GDCM plugin changed, its licence did not).

| Part (version in the pinned image) | Licence | Upstream source | How it is used |
|---|---|---|---|
| Orthanc core (the image's `Orthanc` binary) | GPL-3.0-or-later (the binary prints "Licensing GPLv3+") | https://github.com/orthanc-mirrors/orthanc/blob/master/COPYING | Separate container, configuration only. |
| Orthanc AWS S3 object-storage plugin (2.5.4) | AGPL-3.0 | https://github.com/orthanc-mirrors/orthanc-object-storage/blob/master/COPYING | Unmodified, from the official image; talks to MinIO. |
| Orthanc DICOMweb plugin (1.24) | AGPL-3.0 | https://github.com/orthanc-mirrors/orthanc-dicomweb/blob/master/COPYING | Unmodified, internal network only. |
| Orthanc Worklists plugin (1.0.0) | GPL-3.0-or-later, as the Orthanc core it is built from (no separate licence file found upstream) | https://github.com/orthanc-mirrors/orthanc/blob/master/COPYING | Unmodified. |
| Orthanc GDCM plugin (1.9) | GPL-3.0 | https://github.com/orthanc-mirrors/orthanc-gdcm/blob/master/COPYING | Enabled by the bundle's default (decodes images for previews). Unmodified. |
| Orthanc Explorer 2 | not used | | Disabled (`ORTHANC_EXPLORER_2_ENABLED=false`). |
| Orthanc builder (the image's startup scripts) | AGPL-3.0 | https://github.com/orthanc-server/orthanc-builder/blob/master/LICENSE.txt | The image's entrypoint; unmodified. |
| MinIO and its client (Chainguard images, local stack only) | AGPL-3.0 | https://github.com/minio/minio/blob/master/LICENSE | Dev and test object storage, a separate container. |
| DCMTK (the e2e test modality only) | BSD-3-Clause | https://github.com/DCMTK/dcmtk/blob/master/COPYRIGHT | `storescu` and `dump2dcm` in a test image; nothing ships. |
| Cornerstone3D (`@cornerstonejs/core`, `tools`, `dicom-image-loader`, `metadata`) | MIT | | npm dependencies of the viewer (slice 14), loaded lazily. |
| vtk.js (`@kitware/vtk.js`, via Cornerstone3D) | BSD-3-Clause | | Transitive dependency of Cornerstone3D rendering. |
| comlink | Apache-2.0 | | Transitive dependency of the Cornerstone3D image loader (web workers). |
| `events` | MIT | | Dev-only: browser alias for Node `events` in Storybook and the bundle check; consuming apps need it too. |
| Storybook, Vite, Playwright | MIT / Apache-2.0 | | Dev tools of the viewer package only, never shipped. |
| OpenJPH (HTJ2K encoder, see below) | BSD-2-Clause | https://github.com/aous72/OpenJPH/blob/master/LICENSE | Built from tag 0.33.0 (sha256-checked) in `dicom-server`'s image; its LICENSE is kept at `/usr/share/licenses/openjph/LICENSE`. |
| `@cornerstonejs/codec-openjph` | MIT | | HTJ2K decoding in the viewer (slice 14). |
| Font Awesome Free (`@fortawesome/fontawesome-free`, the SVG sprites) | CC BY 4.0 (icons) | https://fontawesome.com/license/free | Dev-only: Storybook serves the Free `solid`, `regular` and `brands` sprites so the harness draws what hosts see. Never published in the package; attribution is the licence's own banner inside each sprite. |
| `@softistx/material` | Private | | A peer of the viewer only; its icons are used at runtime and never copied here. |

The AGPL network clause applies to a modified plugin; none is modified. Our own code (MIT) reaches Orthanc over HTTP and DICOM only, never linking it.

## HTJ2K encoder

`dicom-server` encodes HTJ2K (transfer syntax `1.2.840.10008.1.2.4.201`) with **OpenJPH** (BSD-2-Clause), its `ojph_compress` built from a pinned release tag (0.33.0, its tarball checked against a pinned sha256) in the `dicom-server` image and run as a bounded subprocess; the DICOM encapsulation is written by `dicom-server`. It keeps its licence notice in the image. Other encoders considered: Kakadu (commercial, refused), OpenJPEG (no HTJ2K), Orthanc's GDCM (no HTJ2K encoder).
