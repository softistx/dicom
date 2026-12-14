# Troubleshooting

Find the message or symptom you see; each entry says when it happens, why, and the fix.

## Calls to `dicom-server`

### `401` on `POST /v1/tickets`, the worklist or the imports

No bearer token, an expired one, or a token of another issuer. `dicom-server` accepts the machine tokens of `CLAVIX_ISSUER` only. Check what the token stands for: `GET /v1/machine/self` returns `clientId`, `tenant` and `scopes`.

### `403 not_machine`

A person's token was sent. Use client credentials (`@softistx/alxia-clavix/machine`), never a user token.

### `403` with a missing scope

The machine client lacks `dicom:tickets`, `dicom:worklist` or `dicom:import`, or the token's `aud` does not contain `CLAVIX_AUDIENCE`. Grant the scope in Clavix and fetch a new token.

### `DicomError: ticket.request` / `ticket.ttl`

The client refuses a bad request before sending it: 1 to 10 study UIDs of digits and dots (at most 64 characters), `ttlSeconds` an integer from 1 to 900. See [tickets](./tickets.md).

### `401 ticket.expired` / `ticket.invalid` / `ticket.revoked` from the relay

The viewer asks `getTicket` for a new ticket once. If it loops, your ticket route is returning a ticket for other studies, or a lifetime that is already past (check clocks between hosts).

### `403 ticket.scope`

The study is not in the ticket, or a `view` ticket asked for the archive. Issue the ticket with every study the viewer shows (current and priors) and `scope: 'download'` for the archive.

### `409 worklist.conflict`

The accession number belongs to another organisation, or you sent another `studyInstanceUid` for an existing entry. See [worklist](./worklist.md).

### `409 worklist.study-conflict`

The `studyInstanceUid` you sent already exists in Orthanc for another patient id. Leave it out to get a generated one, or send the UID of that patient's study.

### `409 study.ambiguous`

More than one study in Orthanc carries the UID (two patients share it, usually from a modality or an import before UIDs were remapped), so the gateway and the HTJ2K transcoder refuse to pick one. Imports remap a colliding UID on commit; fix the older studies in Orthanc by giving one of them a new UID.

### `413 import.too-large` / `422 import.unreadable`

Over `IMPORT_MAX_BYTES` or `IMPORT_MAX_FILES` once unpacked, or not a readable zip of DICOM files. `GET /v1/imports/{id}` lists `skipped` counts. See [import](./import.md).

## Images and events

### A viewer shows the original frames, not HTJ2K

The study is not transcoded yet (`dicom_htj2k_jobs_queued` on `/metrics`), the request had a `Range`, or the instance is skipped in the manifest. See [htj2k](./htj2k.md).

### No "images received" event, or `organizationId: null`

The study is announced only after `STUDY_QUIET_SECONDS` without a new instance. A `null` organisation means no worklist entry matched and the AE title is not in `AE_ORGANIZATIONS`. Orthanc also refuses a store from an AE title that is not in `ACCEPTED_AE_TITLES` or from another address: the modality's IP must be the one listed (Orthanc does not resolve names).

### A `source: "modality"` event for a study you imported

The importing mark expired: a commit that ran longer than 30 minutes lost it, and the follower announced the study. Deliver the import event as the source of truth and deduplicate on `studyInstanceUid` with `update`.

### The same event arrives twice

Delivery is at least once; deduplicate on `eventId`.

## Viewer

### The viewer fails on `EventEmitter` in a Vite app

vtk.js (a Cornerstone dependency) extends Node's `events`. The viewer depends on the `events` package and the repository's own Vite build resolves it without any alias, but a consumer whose bundler resolves the bare `events` to its browser shim (Vite's "externalized for browser compatibility" module) breaks when vtk.js reads `EventEmitter` from it. The exact message was reported without its text and could not be reproduced on the fixture, so quote yours when you report it. The fix is the alias:

```ts
// vite.config.ts
resolve: { alias: { events: 'events/events.js' } }
```

with `events` installed in the app (`bun add events`).

## Deploy

### `/health` is `503`

`GET /health` names the dependency that is down (`orthanc`, `redis`, `s3`). Orthanc waits for MinIO and the bucket; `docker compose logs orthanc minio minio-init`.

### A container stops with a message naming `…_FILE`

A secret file is missing, unreadable or empty (`ORTHANC_REST_PASSWORD_FILE`, `S3_ACCESS_KEY_FILE`, `S3_SECRET_KEY_FILE`). The message never holds the content. See [deploy](./deploy.md#secrets).

### Permission denied reading a secret (Docker Desktop, trial runs)

`make-secrets.sh` writes 0600 files owned by the user who ran it; the containers run as uid 1000, 65532 or root and cannot read your file unless you ran the script as root. On a host, run it with `sudo`. For a throwaway trial on Docker Desktop (Mac, Windows), `chmod 0644` the files. The acceptance e2e does the same with its throwaway secrets. Never leave 0644 secrets on a host.

### `docker compose config` warns about a variable

Every required variable has a `:?` message naming it; copy `deploy/.env.example` and fill it.

### Imports fail with `import.unavailable` after an upgrade

The `dicom-import` volume must be writable by uid 1000; `worklists-init` fixes it at start. If you mounted your own folder, `chown 1000:1000` it.

### `409 import.busy`

The import is being committed by another call. Wait, then read its status; send the commit again only if the status says it failed. See [import](./import.md).

### `422 import.unknown-study`

A study UID you chose in the commit is not in the import. Read the import status and send UIDs from its `studies` list. See [import](./import.md).

### `422 import.patient-mismatch`

A chosen study names several patient ids on the media, so the commit cannot tell whose study it is. Leave that study out, or fix the media and import it again. See [import](./import.md).
