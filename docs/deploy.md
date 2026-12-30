# Deploy guide

How an operator adds the imaging stack to a consuming app's host: Orthanc, `dicom-server`, the Redis it needs and a private MinIO bucket, from one compose fragment. One instance per consuming app, in that app's stack; it is not a shared service.

## What you get

| Service | Role | Limits (CPU / memory) | Published |
| --- | --- | --- | --- |
| `orthanc` | receives DICOM from the modalities, serves the worklist, stores images in the bucket | 0.6 / 1 GB | the DICOM port, on `DICOM_BIND` only |
| `dicom-server` | the gateway: tickets, DICOMweb reads, worklist API, events | 0.75 / 1 GB (HTJ2K transcoding: 128 MB encoder tmpfs; `/tmp` tmpfs of 16 MB; import spool in the `dicom-import` volume) | nothing (joins the `app` network) |
| `redis` | tickets, the event follower's position, queues (append-only file) | 0.15 / 128 MB | nothing |
| `minio` | the private bucket of the images (console off) | 0.35 / 512 MB | nothing |
| `minio-init`, `worklists-init` | one-shots: create the bucket and the account allowed it only, give the index, worklist and import volumes to uid 1000 | 0.1 / 128 MB, 0.1 / 32 MB | nothing |

In steady state the kit stays under 1.9 vCPU and about 2.7 GB (the two one-shot containers add 0.2 vCPU and 96 MB while they run at start). Healthchecks run every 30 s with `wget`, `redis-cli` or a `/dev/tcp` probe (the images have no `curl`).

Networks: `backend` is `internal: true` (no route out; Orthanc REST on 8042, MinIO, Redis and `dicom-server` talk there and nothing of it is published); `modality` holds Orthanc only; `app` holds `dicom-server` only, for your API or BFF to call `http://dicom-server:3000`.

## Prerequisites

- Docker Engine with Compose v2.20 or later (`include`), on a host with 2 vCPU and 3 GB to spare.
- A tunnel to the modalities' network (WireGuard, below). The DICOM port is never published on a public address.
- The Clavix tenant issuer and the `dicom-server` resource identifier (`CLAVIX_ISSUER`, `CLAVIX_AUDIENCE`): `dicom-server` accepts the machine tokens of that issuer only.
- The two images pinned by digest (see "Upgrade by digest").

## Setup

1. Copy `deploy/` next to your compose file (or reference it by git URL) and include it:

   ```yaml
   include:
     - path: ./dicom/compose.yaml
   ```

2. Copy `deploy/.env.example` into your `.env` and fill it: the two image digests, `DICOM_SECRETS_DIR`, `DICOM_BIND`, `ACCEPTED_AE_TITLES`, `AE_ORGANIZATIONS`, `CLAVIX_ISSUER`, `CLAVIX_AUDIENCE`. No secret goes in it.
3. Make the secret files (below).
4. `docker compose config` must print without a warning, then `docker compose up -d`.
5. Join your API or BFF to the `app` network: `networks: [dicom-app]`, declared as `dicom-app: { external: true }` (the name is `DICOM_APP_NETWORK`, default `dicom-app`). Check `GET http://dicom-server:3000/health`: 200 with Orthanc, Redis and the bucket all up.

To try the stack without the registry, build both images from a checkout: `DICOM_ORTHANC_IMAGE=dicom-orthanc:local DICOM_SERVER_IMAGE=dicom-server:local docker compose -f deploy/compose.yaml -f deploy/compose.local.yaml up -d --build`. The acceptance e2e (`bun run test:deploy`) does exactly that with throwaway secrets and a synthetic study.

## Secrets

Every credential is a file; none is in the compose file, the `.env` or `docker inspect` (the services read the files at start and hold the values in their process environment). `bun deploy/make-secrets.ts <folder>` writes them once (random values, never printed, an existing file is kept, see the upgrade below for the one exception):

| File | Content | Owner uid | Read by |
| --- | --- | --- | --- |
| `orthanc_rest_password` | the one Orthanc REST password (24+ characters) | 1000 | `orthanc`, `dicom-server` |
| `s3_access_key`, `s3_secret_key` | the bucket account: read, write and delete in the bucket, nothing else | 1000 | `orthanc`, `dicom-server`, `minio-init` |
| `minio_root_user`, `minio_root_password` | MinIO's root account | 65532 | `minio`, `minio-init` (the user name) |
| `mc_config.json` | the root account, in the bucket client's config | 65532 | `minio-init` |

Folder mode 0700, files 0600. Run the script as root (or `sudo "$(command -v bun)" deploy/make-secrets.ts <folder>`) so the files go to the uids that read them: `dicom-server` runs as the image's `bun` user (1000), Orthanc as 1000 too (`user:` in the compose file, no capability), MinIO as 65532. `minio-init` runs as root with `DAC_READ_SEARCH` only, to read the files of both. As another user the files stay yours and the containers cannot read a 0600 file: fine for a trial with `chmod 0644`, never on a host. `orthanc` and `dicom-server` read `NAME_FILE` variables (`ORTHANC_REST_PASSWORD_FILE`, `S3_ACCESS_KEY_FILE`, `S3_SECRET_KEY_FILE`); a missing or empty file stops the container with a message naming the variable, never its content.

### Without Bun on the host

The script uses nothing but Bun itself, so run it in a container that has Bun: the `dicom-server` image your `.env` pins, or the official `oven/bun` image (the pin is in [`apps/dicom-server/Dockerfile`](../apps/dicom-server/Dockerfile)). Mount the secrets folder and the script, with absolute paths on the host side:

```sh
docker run --rm --network none --user 0:0 \
  -v /opt/dicom/secrets:/secrets \
  -v "$PWD/dicom/make-secrets.ts:/make-secrets.ts:ro" \
  ghcr.io/softistx/dicom-server@sha256:<digest> \
  bun /make-secrets.ts /secrets
```

`--user 0:0` is needed: the `dicom-server` image runs as `bun` (1000), which could not hand files to uid 65532 nor read them back on a second run. As root the script gives each file to its uid on the host, as with `sudo`. The last line names `/secrets`, the folder inside the container. It is for Docker running as root: with rootless Docker or user namespace remapping, the uids on the host are shifted.

To rotate, replace the files, then `docker compose up -d --force-recreate`.

`minio-init` (`minio-init.sh`, copied with the rest of `deploy/`) creates the bucket, the account of `s3_access_key` and a policy that allows that bucket only, on every `up`. MinIO's root account is used by nothing else.

**A secrets folder made before the account existed** holds the root account in `s3_access_key` and `s3_secret_key`. The stack still starts and `minio-init` warns. To move to the bucket account, run `bun deploy/make-secrets.ts <folder>` again (it rewrites those two files only, when they are the root account; root keeps its values), then `docker compose up -d --force-recreate`. The root password was known to Orthanc and `dicom-server` until then: rotate `minio_root_password` and `mc_config.json` as well if that matters.

## WireGuard and the AE allow-list

Orthanc answers only the AE titles listed in `ACCEPTED_AE_TITLES` and only from the host declared for each (it compares the caller's IP, it does not resolve names): `{"ct1":["CT1","10.8.0.10",104]}` is the name, the AE title, the modality's IP and its port. Anything else, an unknown AE title or a known one from another address, is refused. `ORTHANC_AET` is the called AE title the modalities are configured with.

1. Run WireGuard on the host with an address of its own on the tunnel (say `10.8.0.1/24`); each site's router or modality peer gets a fixed address (`10.8.0.10`, …) and `AllowedIPs` limited to the tunnel subnet.
2. Set `DICOM_BIND=10.8.0.1`: the DICOM port (`DICOM_PORT`, 4242) is published on that address only. Never `0.0.0.0`.
3. Allow the port on the tunnel interface only (`ufw allow in on wg0 to any port 4242 proto tcp`), nothing on the public interface.
4. On each modality: called AE title `ORTHANC_AET`, host `10.8.0.1`, port 4242, its own AE title as listed.
5. Test from a modality or a workstation on the tunnel: `echoscu -aet CT1 -aec DICOMHUB 10.8.0.1 4242`, then a store of a synthetic study.

## AE title to organisation

`AE_ORGANIZATIONS` (`{"CT1":"org-1"}`) maps a modality's AE title to the consuming app's organisation for the "images received" event of a study that has no worklist entry. A study with a worklist entry takes the organisation of that entry. A study with neither is still announced, with `organizationId: null`, which the consuming app cannot attribute: add the AE title here.

## Upgrade by digest

The `Images` workflow builds `ghcr.io/softistx/dicom-orthanc` and `ghcr.io/softistx/dicom-server` for `linux/amd64` and `linux/arm64` on a release tag, and prints each digest in the run summary. Pin the digest, never a tag:

```env
DICOM_ORTHANC_IMAGE=ghcr.io/softistx/dicom-orthanc@sha256:<digest>
DICOM_SERVER_IMAGE=ghcr.io/softistx/dicom-server@sha256:<digest>
```

Upgrade: read the release notes, back up (below), change the two digests, `docker compose pull && docker compose up -d`, then check `/health`. Roll back by restoring the previous digests. After the deploy, clean up the old images (below).

**Take the new `deploy/` files with the new images: they move together.** Orthanc now runs as uid 1000 with no capability, and the `worklists-init` one-shot hands the existing `orthanc-db` volume to that uid at start (no manual step; a rollback to a root Orthanc still reads it). The new compose file does not work with an image built before this change. If you bind-mounted your own folder for the index, it ends up owned by 1000.

### Running the Images workflow

`images.yml` runs on a pushed release tag, on a published release, or by hand; it never runs on a push or a pull request. The commit must be one the project already checked (on `develop`). To build and publish:

```sh
# a release tag triggers it
git tag v1.0.0 && git push origin v1.0.0
# or by hand; dry_run builds both images and pushes nothing
gh workflow run images.yml -R softistx/dicom -f dry_run=true
gh workflow run images.yml -R softistx/dicom -f dry_run=false
```

Read each digest in the run summary and put it in your `.env`. If the workflow is disabled in the repository, enable it first (`gh workflow enable images.yml`). The workflow needs `packages: write` for GHCR and nothing else.

## Backup

- **The Orthanc index** (SQLite, in the `orthanc-db` volume) and the worklist entries (`orthanc-worklists`): stop Orthanc for a consistent copy, or use `sqlite3 index ".backup ..."` on the running file, then archive the volume (`docker run --rm -v dicom_orthanc-db:/v:ro -v "$PWD":/b alpine tar czf /b/orthanc-db.tgz -C /v .`). The index can be rebuilt from the bucket only with Orthanc's own tools; keep the backup.
- **The bucket** (`minio-data`, or replicate it with `mc mirror` to another bucket): the images and the derived data. Back it up with the index, taken at close times, since the index points at the objects.
- **Redis** (`redis-data`): tickets and the event follower's position. Losing it revokes live tickets and replays the events of the last stable studies; the events are idempotent downstream.
- Restore on a fresh stack into empty volumes, with the same secret files, then `up -d`.

## Cleaning up after a deploy

Each deploy removes what it replaced; never touch the data volumes:

```sh
docker image prune -f
docker builder prune -f --filter until=24h
```

Never `docker system prune -a` and never `--volumes`: the volumes hold the index, the images and the tickets. `docker compose down` never takes `-v`.

## Operating notes

- **Event markers expire.** The hashes `dicom:events:emitted` and `dicom:events:dose-emitted` keep each study's last emission for `EVENTS_RETENTION_DAYS` (default 90) through a per-field expiry (`HEXPIRE`, Redis 7.4 or later; the kit pins Redis 8). A change replayed after that would emit again, which the consuming app absorbs: event ids are a hash of the study.
- **Worklist leftovers are swept at start.** A crash between a worklist write and its rename leaves a `.<file>.tmp`; `dicom-server` removes them before taking requests.
- **Any holder of `dicom:tickets` can revoke any ticket.** The scope is per instance, not per ticket: `DELETE /v1/tickets/{ticketId}` works for any machine token holding it. This is why there is one `dicom-server` instance per consuming app and the scope is granted to that app's API only.
- **Redis has no password: internal network only.** It is on the internal `backend` network and nothing is published; never publish its port and do not attach other services to that network. A password would not protect a service that anyone on the network can reach anyway.
- **Redis is capped.** `maxmemory` is 96 MB with `noeviction`: a full Redis refuses writes (tickets, event state) rather than evicting.
- **HTJ2K transcoding** runs inside `dicom-server` (one frame at a time, niced, raw samples in a 128 MB tmpfs); `HTJ2K_ENABLED=false` turns it off. See [htj2k.md](./htj2k.md).
- **Imports spool to disk, not memory.** `dicom-server` writes an upload to the `dicom-import` volume (`IMPORT_TMP_DIR=/import`, capped at 4 GiB and 50 000 files per import) so the 16 MB `/tmp` tmpfs stays small. Size the host disk for it; the volume needs no backup.
- **Deploy e2e on Docker Desktop.** See [troubleshooting](./troubleshooting.md#permission-denied-reading-a-secret-docker-desktop-trial-runs): the acceptance e2e writes its throwaway secrets 0644 because Docker Desktop's file sharing hides the uid mapping a Linux host has.
- **No console.** MinIO's console is off and nothing of MinIO is published; reach the bucket from the host with `docker compose exec` into the backend network when you must.

## Limits and measured use

`bun run test:deploy` prints a `docker stats` sample of the running stack after a study was stored; the numbers sit far below the limits above. The limits leave headroom for a study burst (Orthanc) and the ticket and event load (Redis, `dicom-server`).
