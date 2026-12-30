# Contract with the consuming app

What the consuming app needs from `softistx/dicom`. **A change to this contract is agreed with the consuming app before it ships.**

**Packages and deployment**

- `@softistx/dicom` (server client) and `@softistx/dicom-viewer` (React, peer `@softistx/material`), published to
  npmjs through `publish.yml`.
- `dicom-server` and the hardened Orthanc image: one instance per consuming app, deployed in that app's compose stack
  beside its S3 store (MinIO) and Redis, with resource limits. Orthanc is reachable only from dicom-server and on the
  DICOM port the modalities send to.
- Every HTTP endpoint is versioned under `/v1`. Errors are JSON `{ code, message }` with stable codes
  (`ticket.expired`, `ticket.scope`, `study.not-found`, `study.ambiguous`, `worklist.conflict`, `import.too-large`,
  `import.unreadable`, …). The codes each endpoint returns are listed per area below and in the guides
  ([tickets](./tickets.md), [worklist](./worklist.md), [import](./import.md)).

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
- `POST /v1/tickets` refuses a bad request with `400 ticket.request` (the body or the study list is not valid) or
  `400 ticket.ttl` (`ttlSeconds` is not an integer from 1 to 900); `@softistx/dicom`'s client checks the same before it
  sends.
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
- Statuses: `401` with `ticket.missing` (no `Authorization: DicomTicket` header), `ticket.invalid` (unknown or
  malformed), `ticket.expired` or `ticket.revoked` (the viewer asks the app for a new ticket once); `403 ticket.scope`
  (a study outside the ticket, or a `view` ticket asking for the archive); `404 study.not-found` or
  `dicomweb.not-found`; `405 dicomweb.not-served` (STOW-RS, deletion); `406 dicomweb.not-acceptable`;
  `416 dicomweb.range`; `400 dicomweb.bad-query`, `dicomweb.bad-header` or `dicomweb.rejected`;
  `502 dicomweb.upstream` and `504 dicomweb.timeout` when Orthanc does not answer correctly; `409 study.ambiguous`
  when more than one study in Orthanc carries the UID (two patients share it), on every route including the archive.
  A second holder is seen at once, except by frame requests, which may use a lookup up to one second old.

**Modality Worklist**

- `PUT /v1/worklist/{accessionNumber}` (machine token, idempotent) `{ organizationId, accessionNumber, patient: { id,
  issuer, familyName, givenName, birthDate, sex }, procedure: { code, description }, modality, stationAeTitle?,
  scheduledStart, priority: "routine" | "urgent" | "stat", requestingPhysician, studyInstanceUid? }` →
  `{ studyInstanceUid }` (generated under the instance's UID root when not given).
  `DELETE /v1/worklist/{accessionNumber}` removes it.
- Accession numbers belong to the consuming app; `@softistx/dicom` validates them (DICOM SH, at most 16 characters).
- Errors: `409 worklist.conflict` (the accession number belongs to another organisation, or another `studyInstanceUid` for an existing entry), `409 worklist.study-conflict` (the `studyInstanceUid` exists for another patient id).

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

- `POST /v1/imports` (machine token, scope `dicom:import`) `{ organizationId, subject }` → `{ importId, uploadTicket,
  expiresAt, maxBytes, maxFiles }`. The ticket (`<importId>.<secret>`) is valid for one upload, for `IMPORT_TICKET_TTL_SECONDS`.
- `PUT /v1/imports/{importId}/content` with `Authorization: ImportTicket <uploadTicket>` and the zip as the body, streamed
  (no multipart, no base64). The app's relay forwards the browser's body and adds the header. The server stops reading at
  `maxBytes` (4 GiB by default) and answers `413 import.too-large`; a body that is not a readable archive of DICOM files
  answers `422 import.unreadable`. A missing or wrong upload ticket, and an unknown import, answer `401 import.ticket`; an expired one answers `401 import.ticket-expired`.
- `GET /v1/imports/{importId}` → `{ importId, status: "uploading" | "parsed" | "failed", committed, studies:
  [{ studyInstanceUid, dicomPatient: { id, name, birthDate, sex }, studyDate, modalities, description,
  instanceCount }], errors, skipped }`. `dicomPatient` is what the CD says, for the app's identity check. `errors`
  lists `import.patient-mismatch` (a study whose instances name more than one patient id) and, when `failed`, the
  refusal. `skipped` counts what was left out: `directory`, `symlink`, `unsafeName` (`..`, absolute path, backslash),
  `encrypted`, `oversized`, `notDicom`, `dicomdir`, `unsupported` (a transfer syntax Orthanc cannot take), `duplicate`
  and `corrupt` (a bad size or checksum).
- `POST /v1/imports/{importId}/commit` `{ studyInstanceUids, patient: { id, issuer } }` rewrites the patient tags (the
  originals kept in Original Attributes Sequence), stores the chosen studies in Orthanc and emits
  `dicom-study-received` with `source: "import"` and the `importId`. Answers `{ studies: [{ studyInstanceUid,
  instanceCount, event: "emitted" | "unchanged", originalStudyInstanceUid? }] }`. When Orthanc already holds the
  study UID under another patient id, commit stores the study under new Study, Series and SOP UIDs (under
  `DICOM_UID_ROOT`, the same for every instance of the import and for a retry) and keeps the originals in Original
  Attributes Sequence; `studyInstanceUid` is then the new UID and `originalStudyInstanceUid` the one it came with, in
  the commit answer and the import status (the event carries the new UID only). References to the old UIDs inside
  sequences (SR, KO, PR, SEG, RT) are not rewritten. One commit at a time stores a given study UID; another one
  answers `409 import.busy`. Studies not chosen are discarded. A commit that failed part-way
  can be sent again; a committed import answers the same result.
- An import belongs to the machine client that created it (the token's `client_id`). `GET`, `commit` and `DELETE`
  from another client answer `404 import.not-found`, as for an unknown id. The three calls take an optional
  `?organizationId=`: a value other than the creation's answers the same 404.
- `DELETE /v1/imports/{importId}` aborts and removes every file. An import not committed is purged 24 h after its
  creation (`IMPORT_RETENTION_SECONDS`), whatever its state.
- Errors are `{ code, message }`: `import.request`, `import.not-found`, `import.ticket`, `import.ticket-expired`,
  `import.state`, `import.busy`, `import.aborted`, `import.too-large`, `import.unreadable`, `import.unknown-study`,
  `import.patient-mismatch` (a chosen study names several patient identifiers),
  `import.upstream`, `import.unavailable`.
- Caps: 4 GiB and 50 000 files per archive, 256 MiB per instance (`IMPORT_MAX_BYTES`, `IMPORT_MAX_FILES`,
  `IMPORT_MAX_INSTANCE_BYTES`). They apply to the unpacked content and are enforced while streaming, so a zip bomb or
  a lying header stops at the cap.

**Viewer (`@softistx/dicom-viewer`)**

- One component taking the DICOMweb root (the app's relay route), a ticket getter (called again on a 401), the studies
  to show (the current one and priors), and callbacks: `onKeyImage({ studyInstanceUid, seriesInstanceUid,
  sopInstanceUid, frame, windowCenter?, windowWidth?, image })` (`image`: a PNG `Blob` of the rendered viewport with its annotations; the window fields are omitted when the viewport had none, never zero; in comparison mode the capture is of the primary pane only), the measurements,
  and `onRequestDownload(studyInstanceUid)`, which the host answers by minting a `download` ticket (the viewer never does).
- v1 tools: stack scroll and cine, windowing presets (lung, bone, brain…), zoom and pan, length, angle, ROI density,
  MPR for CT and MR, side-by-side priors; a read-only mode (no measurement kept) for patient-facing use.
- Material tokens, theme and dark mode; lazy-loadable (its WASM codecs never in the app's main bundle); runs under a
  nonce-based CSP with at most `'wasm-unsafe-eval'` and same-origin workers.

**Operations**

- `GET /health` (readiness of Orthanc, S3 and Redis) and metrics through `@softistx/telemetry`. The consuming app
  treats imaging as degraded, never as its own failure, when dicom-server is down.

