# dicom
DICOM imaging for the house stack: a hardened Orthanc, a Bun DICOMweb gateway and a React viewer


## Layout

| Path | What |
|---|---|
| `orthanc/` | The hardened Orthanc image (slice 1) |
| `apps/dicom-server` | The Bun DICOMweb gateway in front of Orthanc (private app, not published to npm) |
| `deploy/` | The compose fragment a consuming app includes, and the secret-file helper ([operator guide](docs/deploy.md)) |
| `packages/dicom` | `@softistx/dicom`, server helpers (public) |
| `packages/dicom-viewer` | `@softistx/dicom-viewer`, the React viewer (restricted) |

## Development

```sh
bun install
bun run lint        # biome
bun run typecheck   # bun check
bun run build
bun run test
bun run publish:dry-run   # what publish.yml would publish; publishes nothing
```

Installing the restricted `@softistx` packages (from slice 13) needs a read token in your own `~/.npmrc`; never put one in the repository. Publishing runs only in CI (`publish.yml`).

## Guides

| Guide | For |
|---|---|
| [Deploy](docs/deploy.md) | the operator: the compose kit, secrets, WireGuard, upgrade by digest, backup |
| [Tickets](docs/tickets.md) | the consuming app's API: issue and revoke a view or download ticket |
| [BFF relay](docs/bff-relay.md) | the consuming app's web back end: relay DICOMweb with a ticket |
| [Worklist](docs/worklist.md) | publish the orders your modalities pick from |
| [Events](docs/events.md) | "images received" and dose-report events |
| [Import](docs/import.md) | a CD or a zip of prior studies |
| [HTJ2K](docs/htj2k.md) | background transcoding for faster first images |
| [Viewer](docs/viewer.md) | wiring `@softistx/dicom-viewer` |
| [Troubleshooting](docs/troubleshooting.md) | what an error or a symptom means |
| [Contract](docs/contract.md) and [roadmap](docs/roadmap.md) | what is promised, and what is next |

The plan is in [docs/plan.md](docs/plan.md).
