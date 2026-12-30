# The house Orthanc: the official image, pinned by version AND digest, with
# configuration only. No binary, plugin or source is added or patched.
# Bump the tag and the digest together (docker buildx imagetools inspect).
FROM orthancteam/orthanc:26.12.0@sha256:50c85939a9b4f5755d09f298e54cba420ec208cd21a5d95e1cb8adc76f181d86

# Plugins: DICOMweb, object storage (S3) and Modality Worklist on; the
# Explorer UI (on by default in the bundle) off. GDCM stays on (the bundle's
# default): it only decodes images for previews.
ENV DICOM_WEB_PLUGIN_ENABLED=true \
    AWS_S3_STORAGE_PLUGIN_ENABLED=true \
    WORKLISTS_PLUGIN_ENABLED=true \
    ORTHANC_EXPLORER_2_ENABLED=false \
    GENERATE_HOST_ID_IF_MISSING=true \
    BEFORE_ORTHANC_STARTUP_SCRIPT=/usr/local/bin/check-secrets.sh

# The entrypoint substitutes ${VAR} in /etc/orthanc/*.json from the environment.
COPY orthanc.json /etc/orthanc/orthanc.json
COPY check-secrets.sh /usr/local/bin/check-secrets.sh
COPY entrypoint-secrets.sh /usr/local/bin/entrypoint-secrets.sh
COPY healthcheck.py /usr/local/bin/healthcheck.py

# Compose runs Orthanc as uid 1000 with no capability. Its entrypoint would
# then fail to install the enabled plugins and to write the host id: link the
# plugins here (this is the fixed set of the ENV above, plus GDCM) and hand
# /etc/hostid to that uid. A host id is still generated per container.
RUN cd /usr/share/orthanc \
    && for lib in libOrthancAwsS3Storage.so libOrthancDicomWeb.so libOrthancGdcm.so libOrthancWorklists.so; do \
         test -f "plugins-available/$lib" && ln -s "../plugins-available/$lib" "plugins/$lib" || exit 1; \
       done \
    && chown 1000:1000 /etc/hostid

# Index (SQLite) and the worklist database live on this volume; the images
# themselves are in the object store.
VOLUME ["/var/lib/orthanc/db", "/var/lib/orthanc/worklists"]

# Only the DICOM port is meant to be published, to the modalities' network.
# 8042 (REST, DICOMweb) answers on the stack's internal network only.
EXPOSE 4242

# NAME_FILE secrets are read into NAME, then the bundle's own entrypoint runs.
ENTRYPOINT ["/usr/local/bin/entrypoint-secrets.sh"]
CMD ["/tmp/orthanc.json"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["python3", "/usr/local/bin/healthcheck.py"]
