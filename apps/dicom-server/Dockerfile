# dicom-server: a Bun app, built from the repository root:
#   docker build -f apps/dicom-server/Dockerfile .
# Bun is pinned by version and by the multi-arch index digest (bump both
# together: docker buildx imagetools inspect oven/bun:<tag>). The alpine image
# carries busybox wget for the healthcheck and no other tool is added.
FROM oven/bun:1.4.5-alpine@sha256:da816670775f4c2b4e990b6b1847cf5540dcdc721a42033dd331ce7a88ba6a3b AS build
WORKDIR /repo
COPY package.json bun.lock bunfig.toml tsconfig.base.json build.ts ./
# Every workspace manifest, so the frozen lockfile matches; only dicom-server's dependencies are installed.
COPY apps/dicom-server/package.json apps/dicom-server/package.json
COPY packages/dicom/package.json packages/dicom/package.json
COPY packages/dicom-viewer/package.json packages/dicom-viewer/package.json
RUN bun install --frozen-lockfile --production --filter @softistx/dicom-server
COPY apps/dicom-server/src apps/dicom-server/src
# The accession-number rule is shared with the consuming app's helper (imported by path).
COPY packages/dicom/src/accession.ts packages/dicom/src/accession.ts
COPY apps/dicom-server/tsconfig.json apps/dicom-server/tsconfig.json
RUN cd apps/dicom-server && bun run ../../build.ts

FROM oven/bun:1.4.5-alpine@sha256:da816670775f4c2b4e990b6b1847cf5540dcdc721a42033dd331ce7a88ba6a3b
ENV NODE_ENV=production \
    PORT=3000
WORKDIR /repo/apps/dicom-server
COPY --from=build --chown=bun:bun /repo/node_modules /repo/node_modules
COPY --from=build --chown=bun:bun /repo/apps/dicom-server/node_modules ./node_modules
COPY --from=build --chown=bun:bun /repo/apps/dicom-server/dist ./dist
COPY --from=build --chown=bun:bun /repo/apps/dicom-server/package.json ./package.json
# The `bun` user (uid 1000) of the base image: never root.
USER bun
EXPOSE 3000
# Liveness only (/live): a down dependency is /health's to report, and must not restart this process.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:3000/live"]
CMD ["bun", "dist/main.js"]
