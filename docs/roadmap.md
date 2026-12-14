# Roadmap

What a consuming app gets from `softistx/dicom`, in order. No dates. The plan behind it is [`plan.md`](./plan.md).

## Now

- A hardened Orthanc image that receives images from your modalities and stores them in your own S3-compatible bucket, reachable only inside your stack.
- A deploy fragment to add the imaging services to your stack (secret files, resource limits, the DICOM port on your tunnel only), GHCR images pinned by digest, and the [operator guide](./deploy.md).
- Faster first images: stable studies are transcoded to HTJ2K in the background (bounded in CPU, memory and concurrency) and served when the viewer asks for HTJ2K, the original otherwise ([guide](./htj2k.md)).
- `dicom-server`, a gateway in front of it: DICOMweb reads gated by short opaque per-study tickets that `dicom-server` issues to your API (revocable), audit of every relayed call, `/health` and metrics.

## Next

- A Modality Worklist API, so your devices show the patient and the exam, and accession-number helpers to match the images back to the order.
- `@softistx/dicom` server helpers: a DICOMweb proxy for your BFF route, ticket client, worklist publishing.
- Import of prior studies from a CD or a zip, with a summary for your identity check before anything is stored.
- Radiation dose read from RDSR reports and published as `dicom-dose-report` events.
- `@softistx/dicom-viewer`, a lazy-loaded React viewer on Cornerstone3D themed by `@softistx/material`: key images and a read-only mode (its stack scroll, cine, windowing, measurements, MPR and prior comparison have shipped, below).

## Later

- A Claude Code plugin for the packages, once a second app uses them.
- 3D volume rendering in the viewer.
- Query and retrieve from an external PACS.
- A PostgreSQL index for Orthanc for large sites.
- Study deletion under the consuming app's retention rules.

## Not planned

- Exposing Orthanc's own API, web UI or DICOMweb to a browser.
- One shared imaging service for several apps: each app runs its own instance.

## Shipped

- "Images received" events (`dicom-study-received`) on a Redis queue, with a typed consumer in `@softistx/dicom`.
- Viewer MPR for CT and MR (axial, coronal and sagittal planes linked by a crosshair, shared windowing) and side-by-side comparison with a prior study, with synchronised scroll and windowing you can switch off.
- Viewer measurements read on the image and in a compact list; windowing presets in a select; the series and priors panel folds on a phone.
