# orthanc

The hardened Orthanc image (slice 1 of [docs/plan.md](../docs/plan.md)): built `FROM` `orthancteam/orthanc`, pinned by version and digest, with configuration only. No binary, plugin or source is added or changed. Licences of the pinned version are in [THIRD_PARTY.md](../THIRD_PARTY.md).

## What is configured

| Area | Setting |
|---|---|
| Plugins | DICOMweb, AWS S3 object storage (MinIO, path style, one bucket per instance), Modality Worklist on; Explorer UI off; GDCM stays on (previews). |
| Storage | Images in the S3 bucket; SQLite index and worklist database on volumes (`/var/lib/orthanc/db`, `/var/lib/orthanc/worklists`). A study is stable after 60 s. |
| REST and DICOMweb | Port 8042, never published. Basic auth with one account (`ORTHANC_REST_USER` / `ORTHANC_REST_PASSWORD`) used by `dicom-server` only; WADO-URI off. STOW and every write route are reachable only with that account, on the internal network: nothing outside the stack can call them, and `dicom-server` serves no STOW. |
| DICOM | Port 4242, the only published port: bound to `127.0.0.1` locally and to the tunnel interface in deploy. Only the AE titles of `ACCEPTED_AE_TITLES` (Orthanc's `DicomModalities`: `{"name": ["AET", "<IP address>", port]}`) are served, from their declared IP (Orthanc compares addresses, it does not resolve names), and the called AE title must be `ORTHANC_AET`. `{}` accepts none. |
| Start-up | `check-secrets.sh` refuses to start on a missing or weak password (24+ characters), a missing S3 secret or a missing AE list. |
| Health | `healthcheck.sh` (`GET /system` with the account over `/dev/tcp`), every 30 s. The bundle has no curl or wget. |
| Limits | 1 CPU and 1 GB in compose, `no-new-privileges`. Compose runs it as uid 1000 with every capability dropped. The image links its four plugins (DICOMweb, S3, Worklists, GDCM) at build time and lets uid 1000 write `/etc/hostid`: enabling another plugin by environment needs an image change. |

Credentials come from the environment (a deploy's secret file feeding it); nothing is committed. See `.env.example`.

## Test

`bun run test:orthanc` (heavy: builds the image, boots Orthanc and MinIO in the `dicom-e2e` compose project, a few minutes, announce it first) sends a synthetic study by C-STORE from an allowed AE title, checks a foreign AE title and a wrong called AE title are refused, reads the study back over DICOMweb with the REST account, checks the image is in the bucket, and checks 401 without or with wrong or default credentials, no Explorer UI and no published REST port.

## Secret files

The image's entrypoint (`entrypoint-secrets.sh`) reads `ORTHANC_REST_PASSWORD_FILE`, `S3_ACCESS_KEY_FILE` and `S3_SECRET_KEY_FILE` (a Compose or Docker secret) into the variable without the suffix, then starts the bundle's own entrypoint; the file wins. `check-secrets.sh` then validates the values as before. The deploy fragment uses this so no credential is in the environment.
