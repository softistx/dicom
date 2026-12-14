# dicom-server

The Bun gateway in front of Orthanc (slice 2 of [docs/plan.md](../../docs/plan.md): the foundation; tickets, DICOMweb, worklist and import land in the next slices).

## Endpoints

| Route | Auth | Answers |
|---|---|---|
| `GET /live` | none | 200 while the process is up (the container's probe) |
| `GET /health` | none, internal network | readiness: one entry per dependency (`orthanc`, `redis`, `s3`), 503 when one is down |
| `GET /metrics` | none, internal network | Prometheus text: request counts and durations by route template and status class, `dicom_dependency_up` per dependency |
| `GET /v1/machine/self` | machine token | who the token stands for: `clientId`, `tenant`, `scopes` |

`/health` and `/metrics` are never published outside the stack. Every `/v1` route needs a Clavix **machine** token (`client_credentials`) of the configured issuer whose `aud` contains `CLAVIX_AUDIENCE`; a person's token is refused (403 `not_machine`). Routes then require their scope (`dicom:tickets`, `dicom:worklist`, `dicom:import`) with `machineScope(SCOPES.…)` from `src/auth.ts`. Sender-constrained (DPoP) tokens are refused until the consuming app asks for them.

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
