# Troubleshooting

Find the message or symptom you see; each entry says when it happens, why, and the fix.

## Calls to `dicom-server`

### `401` on `POST /v1/tickets`, the worklist or the imports

No bearer token, an expired one, or a token of another issuer. `dicom-server` accepts the machine tokens of `CLAVIX_ISSUER` only. Check what the token stands for: `GET /v1/machine/self` returns `clientId`, `tenant` and `scopes`. It asks for no scope on purpose: it returns your token's own claims only, so it also answers a token that lacks the scope you need.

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

More than one study in Orthanc carries the UID (two patients share it, usually from a modality or an import before UIDs were remapped), so the gateway and the HTJ2K transcoder refuse to pick one. A second holder is seen at once, except by frame requests, which may use a lookup up to one second old. Imports remap a colliding UID on commit; fix the older studies in Orthanc by giving one of them a new UID.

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

### "externalized for browser compatibility" warnings for `path`, `fs` and `url`

A Vite build of an app that uses the viewer warns that `path`, `fs` (the Cornerstone codec WASM loaders) and `url` (`@oozcitak/url`) were externalized for browser compatibility. The warnings are harmless: those code paths are for Node and never run in the browser. No alias or extra dependency is needed.

## Deploy

### `/health` is `503`

`GET /health` names the dependency that is down (`orthanc`, `redis`, `s3`). Orthanc waits for MinIO and the bucket; `docker compose logs orthanc minio minio-init`.

### A container stops with a message naming `…_FILE`

A secret file is missing, unreadable or empty (`ORTHANC_REST_PASSWORD_FILE`, `S3_ACCESS_KEY_FILE`, `S3_SECRET_KEY_FILE`). The message never holds the content. See [deploy](./deploy.md#secrets).

### `WARNING: the bucket account is MinIO's root account`

`minio-init` prints it when the secrets folder was made before the services had their own account: `s3_access_key` still holds the root account, and the stack runs with it as before. Run `bun deploy/make-secrets.ts <folder>` again ([without Bun on the host](./deploy.md#without-bun-on-the-host)), then `docker compose up -d --force-recreate`. See [deploy](./deploy.md#secrets).

### Permission denied reading a secret (Docker Desktop, trial runs)

`make-secrets.ts` writes 0600 files owned by the user who ran it; the containers run as uid 1000 or 65532 and cannot read your file unless you ran the script as root. On a host, run it with `sudo`. For a throwaway trial on Docker Desktop (Mac, Windows), `chmod 0644` the files. The acceptance e2e does the same with its throwaway secrets. Never leave 0644 secrets on a host.

### Orthanc stops at start with `/etc/hostid: Permission denied`

The compose file runs Orthanc as uid 1000 but the image is older than that change. Pin the Orthanc image of the same release as your `deploy/` files.

### `docker compose config` warns about a variable

Every required variable has a `:?` message naming it; copy `deploy/.env.example` and fill it.

### `DicomError: import.request` (400) on start or commit

The body is invalid. `start` needs `organizationId` and a string `subject` (1 to 256 characters, not an object); `commit` needs 1 to 1000 distinct study UIDs and `patient.id` (plain text, no backslash or control character). A `PUT` without a body also answers it. See [import](./import.md).

### `401 import.ticket` / `import.ticket-expired` on the upload

The upload ticket is wrong, missing, expired (`IMPORT_TICKET_TTL_SECONDS`, 1 h) or the import is unknown: the server does not say which. Send `Authorization: ImportTicket <uploadTicket>` exactly as `start` returned it (`importUploadRequest` builds it), not a machine token, and start a new import after expiry. See [import](./import.md).

### `404 import.not-found`

No such import: wrong id, aborted, or purged after `IMPORT_RETENTION_SECONDS` (24 h) without a commit. The same answer is given for an import that is not yours: the token's `client_id` is not the one that created it, the `organizationId` of the query is not the one of creation, or it was staged by a server that did not record its client yet. Call with the client that created it, or start a new import. See [who may use an import](./import.md#who-may-use-an-import).

### `409 import.state` / `409 import.aborted`

The call does not fit the import's state: a commit before the status is `parsed`, a second upload on the same import, or an import that was aborted. Poll `imports.get` until `parsed`; upload once per import. See [import](./import.md).

### `413 import.too-large` / `422 import.unreadable`

The unpacked archive passed `maxBytes` or `maxFiles` (returned by `start`), or it is not a readable archive of DICOM files. Check the size client side against `maxBytes`, and send a zip of the CD's files. See [import](./import.md).

### `502 import.upstream` / `503 import.unavailable`

`import.upstream`: Orthanc did not take the studies; send the commit again. `import.unavailable`: the import could not be stored (see the next entry for the volume); try again. See [import](./import.md).

### Imports fail with `import.unavailable` after an upgrade

The `dicom-import` volume must be writable by uid 1000; `worklists-init` fixes it at start. If you mounted your own folder, `chown 1000:1000` it.

### `409 import.busy`

The import is being committed by another call, or another import is storing a study with the same UID. Wait, then read the status: if it is `parsed`, send the commit again. A commit whose process died holds its study UIDs for up to 30 minutes. See [import](./import.md).

### `422 import.unknown-study`

A study UID you chose in the commit is not in the import. Read the import status and send UIDs from its `studies` list. See [import](./import.md).

### `422 import.patient-mismatch`

A chosen study names several patient ids on the media, so the commit cannot tell whose study it is. Leave that study out, or fix the media and import it again. See [import](./import.md).
