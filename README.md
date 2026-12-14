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

The plan is in [docs/plan.md](docs/plan.md).
