# Test modality: DCMTK (storescu, dump2dcm) and curl, used only by the compose
# e2e spec. DCMTK is BSD-3-Clause; nothing of it ships in our images.
FROM debian:13-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends dcmtk curl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
