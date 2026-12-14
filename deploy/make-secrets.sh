#!/usr/bin/env bash
# Generates the secret files of the imaging stack into a folder, once.
#   deploy/make-secrets.sh /opt/dicom/secrets
# Refuses to overwrite an existing file (rotate by hand, see docs/deploy.md).
# Values are random and never printed. Files are mode 0600; run as root (or
# with sudo) so they can be handed to the uids that read them:
#   1000   dicom-server (the bun user) and the worklist chown
#   65532  MinIO and its client (Chainguard images)
# Orthanc runs as root and reads any of them. As a non-root user the files stay
# yours (fine for a trial, not for a host).
set -o errexit -o nounset -o pipefail
umask 077

dir="${1:?usage: make-secrets.sh <folder>}"
mkdir -p "$dir"
chmod 0700 "$dir"

random() { openssl rand -hex "$1"; }
write() { # name owner-uid content
  local file="$dir/$1"
  [[ ! -e "$file" ]] || { echo "keeping existing $1" >&2; return 0; }
  printf '%s' "$3" >"$file"
  chmod 0600 "$file"
  if [[ "$(id -u)" == 0 ]]; then chown "$2:$2" "$file"; fi
}

rest="$(random 18)"
s3_user="dicom-$(random 4)"
s3_pass="$(random 18)"

# One value, two readers: MinIO (65532) and dicom-server/Orthanc (1000) each get a copy they can read.
write orthanc_rest_password 1000 "$rest"
write s3_access_key 1000 "$s3_user"
write s3_secret_key 1000 "$s3_pass"
write minio_root_user 65532 "$s3_user"
write minio_root_password 65532 "$s3_pass"
write mc_config.json 65532 "$(printf '{"version":"10","aliases":{"local":{"url":"http://minio:9000","accessKey":"%s","secretKey":"%s","api":"S3v4","path":"auto"}}}' "$s3_user" "$s3_pass")"
echo "secret files written to $dir"
