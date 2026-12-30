#!/usr/bin/env bash
# Generates the secret files of the imaging stack into a folder, once.
#   deploy/make-secrets.sh /opt/dicom/secrets
# Keeps an existing file (rotate by hand, see docs/deploy.md), except an app
# account that is still MinIO's root account.
# Values are random and never printed. Files are mode 0600; run as root (or
# with sudo) so they can be handed to the uids that read them:
#   1000   dicom-server (the bun user) and Orthanc
#   65532  MinIO (Chainguard image) and its root account
# As a non-root user the files stay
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

write orthanc_rest_password 1000 "$(random 18)"
# MinIO's root, for the server and the one-shot that sets the bucket up.
write minio_root_user 65532 "root-$(random 4)"
write minio_root_password 65532 "$(random 24)"
write mc_config.json 65532 "$(printf '{"version":"10","aliases":{"local":{"url":"http://minio:9000","accessKey":"%s","secretKey":"%s","api":"S3v4","path":"auto"}}}' "$(<"$dir/minio_root_user")" "$(<"$dir/minio_root_password")")"
# The account of Orthanc and dicom-server, allowed the bucket only. A folder made
# before it existed holds the root account in s3_*: those two files are
# rewritten (root keeps its values in minio_root_*, so nothing is lost).
if [[ -e "$dir/s3_access_key" ]] && cmp -s "$dir/s3_access_key" "$dir/minio_root_user"; then
  printf '%s' "dicom-$(random 4)" >"$dir/s3_access_key"
  printf '%s' "$(random 18)" >"$dir/s3_secret_key"
  echo "s3_access_key and s3_secret_key were MinIO's root account: replaced. Recreate the stack." >&2
fi
write s3_access_key 1000 "dicom-$(random 4)"
write s3_secret_key 1000 "$(random 18)"
echo "secret files written to $dir"
