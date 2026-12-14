# Radiology / imaging: decisions agreed with the owner (2026-12-14, grilling, confirmed)

A copy of the decisions, anonymised for this public repository. Only "Imaging foundation" and "Image path" concern softistx/dicom; the rest is the consuming app's work and is kept as context.

## Imaging foundation: new repository softistx/dicom (carried by the monitoring session)
- `@softistx/dicom-viewer`: React viewer on Cornerstone3D (MIT); peer `@softistx/material` for tokens, theme, dark mode. Loaded only on the reading page (heavy WASM codecs).
- `@softistx/dicom`: server helpers (DICOMweb proxy client, worklist publishing, accession numbers, "images received" events).
- `dicom-server`: a Bun app on the house stack (@softistx/redis, @softistx/s3, @softistx/telemetry, Clavix machine tokens) in front of an internal-only Orthanc. Orthanc only receives (DICOM C-STORE from modalities) and stores (S3/MinIO). dicom-server does: DICOMweb access with per-study tickets and audit, worklist API (Modality Worklist via Orthanc), "images received" events through a Redis queue, HTJ2K transcoding for progressive display, CD/zip import, RDSR dose extraction, health and metrics.
- `orthanc/`: our hardened Orthanc image (S3 plugin, DICOMweb, worklist, resource limits).
- One instance per app, deployed in the consuming app's stack beside its MinIO. Published to npm via publish.yml only.

## Image path
The consuming app's API checks rights, writes the access log, issues a short per-study ticket. The BFF's DICOMweb route relays to dicom-server with that ticket. The browser talks only to the BFF; images never transit the consuming app's API. the consuming app's API calls dicom-server with a Clavix machine token (app-to-app rule).

## The consuming app (context only: built in the consuming app's own repository, not here)
- Radiology is a service under « Services », like the laboratory: routes `/radiology/...`, a card in the Services hub, enabled per establishment like laboratory/pharmacy. Sub-pages: worklist, schedule, reading (à interpréter), catalogue, patient page `/radiology/patients/:id` with a patient switcher; viewer full screen.
- Request: the existing ServiceRequest with category `imaging` (already planned in the consuming app's laboratory plan); radiology adds its steps: appointment, exam performed, report.
- Catalogue: seeded from the LOINC/RSNA Radiology Playbook, adjustable per establishment (activate, rename, add). Each exam: modality (steers scheduling to rooms/devices of `kind: "imaging"`), report template, double-reading flag.
- Roles: radiologist (reads, writes, signs report) and technologist / manipulateur (schedule, worklist, performs exam). The physician requests and reads the validated result.
- Scheduling of imaging rooms and devices; technologist worklist; Modality Worklist published so devices show the patient, images matched back by accession number.
- Safety checks, automatic, at request and at reception: contrast allergy, renal function (latest eGFR from lab) too low for injection, possible pregnancy before X-ray exams, MRI questionnaire not filled (pacemaker, implants). An alert can be overridden with a reason, written to the record.
- Priority: routine / urgent / immediate; urgent first in the worklist and the reading list, target delay shown (e.g. 1 h for immediate); overdue → alert through the critical-finding path.
- Viewer v1: diagnostic reading: stack scroll and cine, windowing presets (lung, bone, brain…), zoom/pan, length, angle and ROI density measurements, MPR for CT/MR, side-by-side comparison with priors. 3D volume rendering later.
- Report: structured template per exam (indication, technique, findings, conclusion); dictation through a self-hosted Whisper (whisper.cpp, medical vocabulary; audio never leaves our infrastructure; VPS capacity to measure); key images inserted from the viewer; signed validation; printable PDF; correction after validation by a reasoned addendum. Double reading per exam type (second radiologist before publication); a resident drafts, a senior validates.
- Critical finding: the radiologist marks the report critical → the requesting physician is notified at once (bell + push), acknowledgment traced, escalation to the service when not acknowledged in time. Built on @softistx/notify: the consuming app's paused Notifications effort is resumed inside this effort.
- Dose: read from RDSR by dicom-server, shown on the exam, cumulated in the patient record, alert above reference levels.
- Portal: validated report in « Examens » (same delay rule as abnormal lab results), key images, full study in a read-only viewer, DICOM download.
- Priors: CD/zip import in v1 with identity check; external PACS query later.

## Delivery order
1. softistx/dicom foundation (Orthanc, dicom-server, then viewer), by monitoring; in parallel in the consuming app: catalogue, imaging request, roles, scheduling and worklist.
2. Report (templates, Whisper dictation, signature, PDF), critical findings with Notifications on @softistx/notify, dose.
3. Portal and CD import.
One integration branch `feat/radiology` per repository, one PR into develop. A clickable prototype of the screens precedes any code.
