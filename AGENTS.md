# AGENTS.md

`dicom` is the house imaging foundation: a hardened Orthanc image (`orthanc/`), a Bun gateway in front of it (`apps/dicom-server`), server helpers for a consuming app (`@softistx/dicom`) and a React viewer (`@softistx/dicom-viewer`). The plan is [`docs/plan.md`](docs/plan.md), the decisions [`docs/decisions-2026-12.md`](docs/decisions-2026-12.md); the effort is tracked in issue #1 and runs on the integration branch `feat/v1`.

The owner's global rules apply (`~/.claude/CLAUDE.md`: worktrees, integration branches, Conventional Commits, light CI, merges and releases, compose resource limits, in-house packages, the app-to-app rule); this file states only what is this repository's own.

## Public repository

- **No private name.** No private application, client, host, domain, key, token or real patient data in any file, fixture, issue, commit or PR. The first consumer is "the consuming app". Test studies are synthetic or from a public anonymised set, with their licence noted.
- **No secret in the repository.** Keys, tokens and credentials come from secret files or CI secrets.

## Publishing

- npm packages publish to registry.npmjs.org only, through CI's `publish.yml` (tag, release or `workflow_dispatch`, the org secret `NPM_TOKEN`, an idempotent `scripts/publish.ts`). Never a local publish, never another registry.
- `@softistx/dicom` is public (`publishConfig.access: "public"`). `@softistx/dicom-viewer` depends on the private `@softistx/material` and publishes with `publishConfig.access: "restricted"`.
- Installing the restricted `@softistx` packages needs a read token: an org secret in CI, the developer's own `~/.npmrc` locally; never a token in the repository.

## Font Awesome Pro never lands here

No Font Awesome Pro sprite, icon file or artwork in any git-tracked file, packed tarball, `docs/` or built Storybook. The viewer takes its icons from `@softistx/material` at runtime. `bun run verify:no-pro-icons` (mirroring material's guard) is a step of the green bar and of `publish.yml` before the publish.

## Orthanc

- **Never exposed.** Orthanc's REST API, web UI and DICOMweb answer on the stack's internal network only, to `dicom-server`. Only the DICOM port is published, to the modalities' network. Every outside read goes through `dicom-server`.
- **Never linked.** Orthanc (GPLv3, its plugins GPL/AGPL) runs as its own container built `FROM` a pinned official image, configured only (JSON, environment). No Orthanc source is copied, patched or linked; our code talks to it over HTTP and DICOM. A change that needs a modified Orthanc or plugin is refused and raised with the owner.
- Every licence relied on is recorded in `THIRD_PARTY.md` and `orthanc/README.md` for the pinned version.

## dicom-server

- House stack only: `@softistx/redis`, `@softistx/s3`, `@softistx/telemetry`, Clavix machine tokens verified with `@softistx/alxia-clavix/machine`. No API key, no shared secret.
- Image reads require a per-study ticket and are held to that study. Machine routes (worklist, import, queries) require a machine token.
- Audit lines and logs carry identifiers (ticket, study, series), never image data or patient names.
- An import is bound to the machine client that created it (`apps/dicom-server/src/imports/owner.ts`). A Clavix machine token carries no organisation, so `organizationId` is the consuming app's own statement: assumed, **one consuming app per instance**, and that app sends the organisation of its signed-in user. Do not add a route on an import without the owner check.
- Imported instances reach Orthanc through `storeStudy` (`apps/dicom-server/src/imports/commit-study.ts`) only: it holds the Redis lock on the original study UID from the check for another patient to the last post. A post outside it can put two patients on one UID.
- Originals are never altered; derived data (HTJ2K frames, imports in quarantine) lives beside them in object storage.
- Every compose service sets `deploy.resources.limits`; one instance per consuming app, in its stack.

## The API contract

The shapes of tickets, the worklist, events and import are agreed with the consuming app ("Contract with softistx/dicom"). Issues marked "contract to confirm" do not fix a public shape before it lands; a breaking change to it is a major version.

## House rules

- Type checking is `bun check` (the `typecheck` script); no script is named `check`. `bun.lock` is committed.
- The viewer stays lazy: nothing heavy (Cornerstone, WASM codecs) in a consuming page's main bundle.
- `plugins/dicom` (later, once a second app uses the packages) is the repository's Claude Code plugin, with no `version` field.
