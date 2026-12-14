# dicom-server

The Bun gateway in front of Orthanc (slice 2 of [docs/plan.md](../../docs/plan.md): the foundation; tickets, DICOMweb, worklist and import land in the next slices).

## Endpoints

| Route | Auth | Answers |
|---|---|---|
| `GET /live` | none | 200 while the process is up (the container's probe) |
| `GET /health` | none, internal network | readiness: one entry per dependency (`orthanc`, `redis`, `s3`), 503 when one is down |
| `GET /metrics` | none, internal network | Prometheus text: request counts and durations by route template and status class, `dicom_dependency_up` per dependency |
| `GET /v1/dicomweb/*` | `Authorization: DicomTicket <ticket>` | the DICOMweb gateway, see below |
| `GET /v1/machine/self` | machine token | who the token stands for: `clientId`, `tenant`, `scopes` |

`/health` and `/metrics` are never published outside the stack. Every `/v1` route needs a Clavix **machine** token (`client_credentials`) of the configured issuer whose `aud` contains `CLAVIX_AUDIENCE`; a person's token is refused (403 `not_machine`). Routes then require their scope (`dicom:tickets`, `dicom:worklist`, `dicom:import`) with `machineScope(SCOPES.…)` from `src/auth.ts`. Sender-constrained (DPoP) tokens are refused until the consuming app asks for them.

## DICOMweb gateway

`/v1/dicomweb/*` is outside the machine guard: each request carries a ticket (`Authorization: DicomTicket <ticketId>.<secret>`, issued by `POST /v1/tickets`) that is checked on every call, with the study the path names. 401 for a missing, unknown, expired or revoked ticket, 403 for a study outside the ticket (or the wrong scope), 404 for a path that is not served or a resource Orthanc does not have, 405 for any method but GET.

| Path (after `/v1/dicomweb`) | Scope | Serves |
|---|---|---|
| `GET /studies`, `/series`, `/instances` | `view` | QIDO-RS over the ticket's studies only: one query per study of the ticket, merged, a client `StudyInstanceUID` can only narrow it |
| `GET /studies/{s}/series`, `…/instances`, `…/series/{x}/instances` | `view` | QIDO-RS inside one study |
| `…/metadata`, `…/frames/{n,…}`, `…/rendered`, `…/thumbnail`, `…/bulk/{tag}` (study, series or instance level where DICOMweb has them) | `view` | WADO-RS, streamed without buffering |
| `GET /studies/{s}/archive` | `download` | a zip of the study's DICOM files with a DICOMDIR |

STOW-RS, deletion and a whole-study retrieve are not served. Only `Accept` and `Range` reach Orthanc (validated); the transfer syntax in `Accept` is passed through, and when Orthanc cannot produce it the gateway retries once with `transfer-syntax=*` (HTJ2K transcoding comes later). Paths and query strings are rebuilt from a whitelist, never forwarded as sent; Orthanc's error text never reaches the caller (it is mapped to 400, 404, 406, 416, 502 or 504). Responses are `cache-control: private, no-store`. `BulkDataURI`s inside metadata are not rewritten yet.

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
| `HEALTH_TIMEOUT_MS` | per-dependency check timeout, default 2000 |

## Run

```sh
bun run --filter @softistx/dicom-server build
docker build -f apps/dicom-server/Dockerfile -t dicom-server .
```

Logs and spans go through `@softistx/telemetry` as JSON lines on stdout; they carry identifiers (route template, status), never image data or patient names.
