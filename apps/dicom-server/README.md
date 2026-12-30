# dicom-server

The Bun gateway in front of Orthanc (guides for tickets, DICOMweb, worklist, events and import are in [docs/](../../docs/)).

## Endpoints

| Route | Auth | Answers |
|---|---|---|
| `GET /live` | none | 200 while the process is up (the container's probe) |
| `GET /health` | none, internal network | readiness: one entry per dependency (`orthanc`, `redis`, `s3`), 503 when one is down |
| `GET /metrics` | none, internal network | Prometheus text: request counts and durations by route template and status class, `dicom_dependency_up` per dependency, `dicom_htj2k_*` for the transcoding |
| `PUT /v1/worklist/{accessionNumber}` | machine token, scope `dicom:worklist` | publishes or replaces a Modality Worklist entry (idempotent), `{ studyInstanceUid }` |
| `DELETE /v1/worklist/{accessionNumber}` | machine token, scope `dicom:worklist` | removes it (204, also when already gone); `?organizationId=` is required (400 without it), another organisation's entry is a 409 |
| `GET /v1/dicomweb/*` | `Authorization: DicomTicket <ticket>` | the DICOMweb gateway, see below |
| `GET /v1/machine/self` | machine token, any scopes or none | who the token stands for: `clientId`, `tenant`, `scopes`. No scope is required on purpose: it returns the caller's own claims only, and serves to diagnose a token that lacks a scope |

`/health` and `/metrics` are never published outside the stack. Every `/v1` route needs a Clavix **machine** token (`client_credentials`) of the configured issuer whose `aud` contains `CLAVIX_AUDIENCE`; a person's token is refused (403 `not_machine`). Routes then require their scope (`dicom:tickets`, `dicom:worklist`, `dicom:import`) with `machineScope(SCOPES.…)` from `src/auth.ts`. Sender-constrained (DPoP) tokens are refused until the consuming app asks for them.

## DICOMweb gateway

`/v1/dicomweb/*` is outside the machine guard: each request carries a ticket (`Authorization: DicomTicket <ticketId>.<secret>`, issued by `POST /v1/tickets`) that is checked on every call, with the study the path names. 401 for a missing, unknown, expired or revoked ticket, 403 for a study outside the ticket (or the wrong scope), 404 for a path that is not served or a resource Orthanc does not have, 405 for any method but GET.

| Path (after `/v1/dicomweb`) | Scope | Serves |
|---|---|---|
| `GET /studies`, `/series`, `/instances` | `view` | QIDO-RS over the ticket's studies only: one query per study of the ticket, merged, a client `StudyInstanceUID` can only narrow it |
| `GET /studies/{s}/series`, `…/instances`, `…/series/{x}/instances` | `view` | QIDO-RS inside one study |
| `…/metadata`, `…/frames/{n,…}`, `…/rendered`, `…/thumbnail`, `…/bulk/{tag}` (study, series or instance level where DICOMweb has them) | `view` | WADO-RS, streamed without buffering (metadata excepted: see below) |
| `GET /studies/{s}/archive` | `download` | a zip of the study's DICOM files with a DICOMDIR |

STOW-RS, deletion and a whole-study retrieve are not served. Only `Accept` and `Range` reach Orthanc (validated); the transfer syntax in `Accept` is passed through, and when Orthanc cannot produce it the gateway retries once with `transfer-syntax=*` (a transcoded study is served as stored HTJ2K when the request asks for it first, see [HTJ2K transcoding](../../docs/htj2k.md)). Paths and query strings are rebuilt from a whitelist, never forwarded as sent; Orthanc's error text never reaches the caller (it is mapped to 400, 404, 406, 416, 502 or 504). Responses are `cache-control: private, no-store`. `BulkDataURI` and `RetrieveURL` values in metadata are rewritten to the gateway's own paths. Metadata and merged searches are therefore the only answers held in memory: at most 32 MiB each (larger is a 502), and two at a time, the others waiting their turn.

Every call is logged once, when the body ends, by `dicom-server.audit`: ticket id, organisation, subject, study, method, path, status, bytes and outcome (`complete`, `aborted`, `error`). Never the ticket secret, the query string, a patient name or image data.

## Configuration

Read once at start-up; a missing or malformed value stops the process (exit 78) and the log names every refused variable, never a value.

| Variable | Meaning |
|---|---|
| `PORT` | listening port, default 3000 |
| `ORTHANC_URL`, `ORTHANC_REST_USER`, `ORTHANC_REST_PASSWORD` | Orthanc's internal REST API and its one account (basic auth) |
| `ORTHANC_TIMEOUT_MS` | per-call timeout, default 5000 |
| `REDIS_URL` | `redis://` or `rediss://` |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY` | the object store |
| `CLAVIX_ISSUER`, `CLAVIX_AUDIENCE` | the issuer of accepted machine tokens and this resource's identifier |
| `WORKLIST_DIR` | the folder Orthanc's Worklists plugin reads, default `/var/lib/orthanc/worklists` (the shared `orthanc-worklists` volume, writable by uid 1000) |
| `DICOM_UID_ROOT` | UID root of generated study UIDs, at most 40 characters, default `2.25` (UUID-derived, no registered root needed) |
| `AE_ORGANIZATIONS` | JSON object mapping a modality's AE title to an organisation id, the fallback when no worklist entry matches, default `{}` |
| `EVENTS_POLL_MS` | how often the change feed is polled, default 2000 |
| `IMPORT_TMP_DIR` | where an upload is spooled while it is read (local disk, emptied on every path), default `<tmp>/dicom-import` |
| `IMPORT_MAX_BYTES` / `IMPORT_MAX_FILES` / `IMPORT_MAX_INSTANCE_BYTES` | import caps, default 4 GiB, 50 000 files, 256 MiB per instance |
| `IMPORT_TICKET_TTL_SECONDS` / `IMPORT_RETENTION_SECONDS` / `IMPORT_SWEEP_MS` | upload ticket life (3600), purge of an uncommitted import (86400), purge interval (600000) |
| `HEALTH_TIMEOUT_MS` | per-dependency check timeout, default 2000 |
| `HTJ2K_*` | the background HTJ2K transcoding and its limits (concurrency, timeouts, CPU, memory, nice), see [HTJ2K transcoding](../../docs/htj2k.md) |

## Run

```sh
bun run --filter @softistx/dicom-server build
docker build -f apps/dicom-server/Dockerfile -t dicom-server .
```

Logs and spans go through `@softistx/telemetry` as JSON lines on stdout; they carry identifiers (route template, status), never image data or patient names.

## Worklist

Orthanc's Worklists plugin answers a modality's C-FIND from `.wl` files and has no REST route to add one, so dicom-server writes them to the shared folder (`src/worklist.ts`, `src/dicom-file.ts`): a temporary name then a rename, so Orthanc never reads half a file. A `.json` sidecar keeps the organisation and the study instance UID.

- The accession number is a DICOM SH of at most 16 printable ASCII characters (no backslash); anything else is a 400 `worklist.invalid-accession`. A body that is not valid is a 400 `worklist.invalid` naming the refused fields (never their values).
- Publishing the same accession number again replaces the entry and keeps its study UID. `scheduledStart` is the local wall-clock time of the modality's site, taken as written.
- `worklist.conflict` (409): the accession number belongs to another organisation, or a different `studyInstanceUid` is given for an existing entry.
- A folder that cannot be written is a 503 `worklist.unavailable`.

## Images received

`src/events/` follows Orthanc's change feed (`/changes`) and publishes one `dicom-study-received` job per study on the Redis queue, once Orthanc reports the study stable (`StableStudy`). The quiet period is Orthanc's `StableAge`, which compose sets from `STUDY_QUIET_SECONDS` (default 60); dicom-server does not wait itself. When more instances arrive later the study is published again with `update: true`.

- The feed position and the last published instance count per study are kept in Redis (`dicom:events:since`, `dicom:events:emitted`), so a restart resumes where it stopped. Delivery is at least once: the job id is deterministic, so a repeat is a no-op, and the position is saved only after the job is queued.
- `organizationId` comes from the worklist sidecar of the study's accession number, else from `AE_ORGANIZATIONS` by the sending AE title, else it is `null`.
- Logs carry identifiers and counts only, never patient fields.
- `createStudyEvents().emit()` is the hook for `source: "import"` (CD / zip import, below).

Consume the queue with `consumeStudyReceived` from `@softistx/dicom`.

## CD and zip import

`src/imports/` takes a CD image or a zip from the app's relay, shows what it holds, and stores the studies the app confirms. The contract is in [docs/contract.md](../../docs/contract.md).

- The upload is streamed to a private temporary file under the byte cap, then the zip is read from disk: the central directory first, then each entry inflated through a counter that stops at the size it declared. Nothing is held whole in memory except one instance at commit.
- **Entry names are never paths.** Each file goes to a key the server chose (`quarantine/<importId>/<n>.dcm`); a `..`, absolute, drive-letter or backslash name is skipped and counted. Symbolic links, encrypted entries, zip64 and multi-disk archives are never followed or guessed at. Non-DICOM files, a DICOMDIR and unsupported transfer syntaxes are skipped and counted, not refused.
- An import is held to the machine client (`client_id`) that created it, and to the `organizationId` query parameter when a call sends one; anything else answers as an unknown import (`src/imports/owner.ts`, [who may use an import](../../docs/import.md#who-may-use-an-import)).
- Quarantine is the private bucket. An import is purged on abort, on commit, on any failure and after 24 h; a sweep also removes quarantine objects and temporary files whose import is gone.
- The commit rewrites `PatientID` (and the issuer), keeping the originals in Original Attributes Sequence, posts each instance to Orthanc, and emits the event itself. While it posts, the study is marked as importing in Redis, so the change-feed follower skips it however slow the commit is; afterwards the follower finds the same instance count already emitted and stays silent.
- When Orthanc already holds the study UID under another patient id, the commit stores the study under new Study, Series and SOP UIDs (under `DICOM_UID_ROOT`, the same for a retry), keeping the originals in Original Attributes Sequence. The answer and the import status give the new `studyInstanceUid` and the `originalStudyInstanceUid`; the event carries the new UID. See [import](../../docs/import.md).
- A study whose instances name several patient identifiers is flagged `import.patient-mismatch` and the commit refuses it (422). Beyond the patient id, the issuer and a colliding study UID, the commit rewrites nothing: the patient name, birth date and sex keep the values on the media.
- The server holds up to 4 GiB per open upload on `IMPORT_TMP_DIR`: size the disk for the uploads you expect at once. There is no per-organisation cap on open imports yet.
- Known limits: an upload cut mid-way stays `uploading` until the purge (the app creates a new import); a commit that fails part-way leaves some instances in Orthanc, and the retry stores the rest (the event is emitted once); importing the same study again with the same instance count is `event: "unchanged"` and emits nothing.
- Run the end-to-end with `bun run test:import` (a synthetic zip generated in the test, no patient data).

## Dose reports

When a stable study holds a Radiation Dose SR (X-Ray Radiation Dose SR, SOP class `1.2.840.10008.5.1.4.1.1.88.67`), the follower also publishes one `dicom-dose-report` job (`src/events/dose-reports.ts`, the SR reader in `src/events/rdsr.ts`). It reads the SR series of the study from Orthanc (`/instances/{id}/tags?simplify`), takes the latest report when there are several, and extracts CTDIvol (the highest mean per CT acquisition), DLP and DAP totals, fluoroscopy time, the device serial number and each irradiation event, converting to mGy, mGy.cm, Gy.cm2 and seconds. A total the report lacks is rebuilt from its events; a value in a unit that cannot be converted is `null`.

- The job id is a hash of the study and the report's SOP instance UID, and the last emitted id per study is kept in Redis (`dicom:events:dose-emitted`), so a replay or a later stable event for the same report adds nothing. A report that cannot be read is logged and skipped; an Orthanc or Redis failure makes the follower retry the change.
- No SR, no event. The payload carries identifiers and dose values only, no patient name.

Consume the queue with `consumeDoseReport` from `@softistx/dicom`.
