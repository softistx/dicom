# Contract with the consuming app

What the consuming app needs from `softistx/dicom`. **A change to this contract is agreed with the consuming app before it ships.**

**Packages and deployment**

- `@softistx/dicom` (server client) and `@softistx/dicom-viewer` (React, peer `@softistx/material`), published to
  npmjs through `publish.yml`.
- `dicom-server` and the hardened Orthanc image: one instance per consuming app, deployed in that app's compose stack
  beside its S3 store (MinIO) and Redis, with resource limits. Orthanc is reachable only from dicom-server and on the
  DICOM port the modalities send to.
- Every HTTP endpoint is versioned under `/v1`. Errors are JSON `{ code, message }` with stable codes
  (`ticket.expired`, `ticket.scope`, `study.not-found`, `worklist.conflict`, `import.too-large`,
  `import.unreadable`, …).

**Authentication**

- The consuming app's API calls dicom-server with a Clavix machine token (client credentials), audience the
  dicom-server resource, scopes `dicom:tickets`, `dicom:worklist`, `dicom:import`. No API key, no shared secret.
- The consuming app's web back end (BFF) holds no machine token: it only relays a ticket. dicom-server never calls the
  consuming app over HTTP; it answers through Redis queues.
- Every call and every event carries `organizationId`: the consuming app may be multi-tenant, and one dicom-server
  serves all its tenants.

**Tickets**

- `POST /v1/tickets` (machine token) `{ organizationId, scope: "view" | "download", studyInstanceUids: string[] (1 to
  10: a study and its priors), subject: { kind: "staff" | "patient", id }, ttlSeconds? (default 300, max 900) }` →
  `{ ticketId, ticket, expiresAt }`. The ticket is opaque, bound to those studies and that scope, never to a user
  token. `DELETE /v1/tickets/{ticketId}` revokes it (any holder of the `dicom:tickets` scope can revoke any ticket of the instance: one instance per consuming app, see [deploy](./deploy.md)).
- The consuming app checks the user's rights and writes its own access log before asking for a ticket; dicom-server
  audits each relayed call (ticket id, subject, study, path, bytes) and serves nothing outside the ticket's studies.

**DICOMweb through the app's relay**

- The browser talks only to the consuming app's BFF. The viewer sends `X-Dicom-Ticket: <ticket>` to a relay route of
  the BFF, which checks the user's session and forwards to `dicom-server /v1/dicomweb/*` with
  `Authorization: DicomTicket <ticket>`, streaming bodies both ways (no buffering) and passing `Range`, `Accept` and the
  transfer-syntax negotiation untouched. Images never transit the app's API.
- Served: QIDO-RS (series and instances of a ticketed study, and the other studies the ticket lists), WADO-RS
  metadata, frames (HTJ2K `1.2.840.10008.1.2.4.201` preferred for progressive display, with a fallback), rendered
  (thumbnails and key images), bulkdata. Not served through a ticket: STOW-RS and deletion.
- `scope: "download"`: `GET /v1/dicomweb/studies/{uid}/archive` streams a zip of the DICOM files (with a DICOMDIR).
- Statuses: 401 ticket missing or expired (the viewer asks the app for a new one), 403 study outside the ticket, 404.

**Modality Worklist**

- `PUT /v1/worklist/{accessionNumber}` (machine token, idempotent) `{ organizationId, accessionNumber, patient: { id,
  issuer, familyName, givenName, birthDate, sex }, procedure: { code, description }, modality, stationAeTitle?,
  scheduledStart, priority: "routine" | "urgent" | "stat", requestingPhysician, studyInstanceUid? }` →
  `{ studyInstanceUid }` (generated under the instance's UID root when not given).
  `DELETE /v1/worklist/{accessionNumber}` removes it.
- Accession numbers belong to the consuming app; `@softistx/dicom` validates them (DICOM SH, at most 16 characters).

**"Images received" event**

- Redis queue `dicom-study-received` (through `@softistx/redis`, whose queue names cannot hold a colon), delivered at least once, emitted when a study is
  stable (no new instance for a configurable quiet period) and emitted again with `update: true` when instances arrive
  later: `{ eventId, organizationId | null, studyInstanceUid, accessionNumber | null, update, source: "modality" |
  "import", importId | null, dicomPatient: { id, name, birthDate, sex }, modalities, studyDate, description,
  seriesCount, instanceCount, receivedAt }`. `organizationId` comes from the worklist entry matched by accession
  number, else from the sending AE title's mapping, else null.

**RDSR dose event**

- Redis queue `dicom-dose-report` (hyphen: `@softistx/redis` queue names cannot hold a colon), at least once, emitted
  with the study's events once it is stable and holds a Radiation Dose SR: `{ eventId, organizationId | null,
  studyInstanceUid, accessionNumber | null, modality | null, ctdiVolMaxMGy | null, dlpTotalMGyCm | null,
  dapTotalGyCm2 | null, fluoroscopyTimeSeconds | null, irradiationEvents: [{ uid | null, acquisitionType | null,
  ctdiVolMGy | null, dlpMGyCm | null, dapGyCm2 | null }], deviceSerial | null, reportedAt }`. Units are fixed as named
  (mGy, mGy.cm, Gy.cm2, seconds); a value the report does not carry, or carries in a unit that cannot be converted, is
  null. `eventId` is deterministic (study and report SOP instance), so a re-read of the same report is a no-op; a
  replaced or added report gives a new event. No RDSR, no event: "no dose data" is the absence of one.

**CD and zip import**

- `POST /v1/imports` (machine token) `{ organizationId, subject }` → `{ importId, uploadTicket, expiresAt }`. The
  browser uploads through the app's relay to `PUT /v1/imports/{importId}/content` with the upload ticket, streamed,
  under a size cap the server states.
- `GET /v1/imports/{importId}` → `{ status: "uploading" | "parsed" | "failed", studies: [{ studyInstanceUid,
  dicomPatient, studyDate, modalities, description, instanceCount }], errors }`.
- `POST /v1/imports/{importId}/commit` `{ studyInstanceUids, patient: { id, issuer } }` rewrites the patient tags (the
  originals kept in Original Attributes Sequence), moves the studies out of quarantine and emits
  `dicom-study-received` with `source: "import"`. `DELETE /v1/imports/{importId}` aborts; an uncommitted import is
  purged after 24 h.

**Viewer (`@softistx/dicom-viewer`)**

- One component taking the DICOMweb root (the app's relay route), a ticket getter (called again on a 401), the studies
  to show (the current one and priors), and callbacks: `onKeyImage({ studyInstanceUid, seriesInstanceUid,
  sopInstanceUid, frame })` and the measurements.
- v1 tools: stack scroll and cine, windowing presets (lung, bone, brain…), zoom and pan, length, angle, ROI density,
  MPR for CT and MR, side-by-side priors; a read-only mode (no measurement kept) for patient-facing use.
- Material tokens, theme and dark mode; lazy-loadable (its WASM codecs never in the app's main bundle); runs under a
  nonce-based CSP with at most `'wasm-unsafe-eval'` and same-origin workers.

**Operations**

- `GET /health` (readiness of Orthanc, S3 and Redis) and metrics through `@softistx/telemetry`. The consuming app
  treats imaging as degraded, never as its own failure, when dicom-server is down.

