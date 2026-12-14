# dicom-server: a Bun app, built from the repository root:
#   docker build -f apps/dicom-server/Dockerfile .
# Bun is pinned by version and by the multi-arch index digest (bump both
# together: docker buildx imagetools inspect oven/bun:<tag>). The alpine image
# carries busybox wget for the healthcheck and no other tool is added.
# OpenJPH (BSD-2-Clause): the HTJ2K encoder, built from a pinned release whose
# tarball is checked by its sha256, as static binaries (nothing else is added to
# the runtime image). Keep OPENJPH_VERSION equal to `OPENJPH_VERSION` in
# src/htj2k/encoder.ts (a spec checks it): the version is part of every stored key.
FROM alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f AS openjph
ARG OPENJPH_VERSION=0.33.0
ARG OPENJPH_SHA256=3437f296ff8531b35558650b0ed7fde45cad39394329eef4064a3d4900cf101f
RUN apk add --no-cache build-base cmake curl linux-headers
WORKDIR /src
RUN curl -fsSL -o openjph.tgz "https://github.com/aous72/OpenJPH/archive/refs/tags/${OPENJPH_VERSION}.tar.gz" \
 && echo "${OPENJPH_SHA256}  openjph.tgz" | sha256sum -c - \
 && tar -xzf openjph.tgz --strip-components=1 \
 && cmake -S . -B build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DOJPH_ENABLE_TIFF_SUPPORT=OFF -DCMAKE_EXE_LINKER_FLAGS="-static" \
 && cmake --build build --target ojph_compress ojph_expand -j2 \
 && mkdir -p /out && cp build/src/apps/ojph_compress/ojph_compress build/src/apps/ojph_expand/ojph_expand /out/ \
 && strip /out/ojph_compress /out/ojph_expand \
 && cp LICENSE /out/OPENJPH-LICENSE \
 && (/out/ojph_compress -h 2>&1 || true) | head -3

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
COPY --from=openjph /out/ojph_compress /out/ojph_expand /usr/local/bin/
COPY --from=openjph /out/OPENJPH-LICENSE /usr/share/licenses/openjph/LICENSE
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
