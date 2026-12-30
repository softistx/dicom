#!/usr/bin/env bash
# One-shot: the private bucket, and the account Orthanc and dicom-server use,
# allowed that bucket only. It runs in the MinIO server image (which ships mc and
# a shell). The alias `local` (/mc/config.json) is MinIO's root. The keys of the
# app's account come from files and reach mc on stdin, never on a command line.
set -o errexit -o nounset -o pipefail

bucket="${S3_BUCKET:-dicom}"
policy="bucket-$bucket"
access="$(<"$S3_ACCESS_KEY_FILE")"
secret="$(<"$S3_SECRET_KEY_FILE")"

mc mb --ignore-existing "local/$bucket"

# A secrets folder made before the app had its own account: s3_* is the root
# account. Keep the stack up and say so; make-secrets.sh makes the new pair.
if [[ "$access" == "$(<"$MINIO_ROOT_USER_FILE")" ]]; then
  echo "WARNING: the bucket account is MinIO's root account. Run make-secrets.sh on the secrets folder again, then recreate the stack (docs/deploy.md, Secrets)." >&2
  exit 0
fi

# Both calls replace what is there, so a later run or a rotated key converges.
printf '%s\n%s\n' "$access" "$secret" | mc admin user add local >/dev/null
cat >/mc/policy.json <<JSON
{"Version":"2012-10-17","Statement":[
{"Effect":"Allow","Action":["s3:GetBucketLocation","s3:ListBucket","s3:ListBucketMultipartUploads"],"Resource":["arn:aws:s3:::$bucket"]},
{"Effect":"Allow","Action":["s3:GetObject","s3:PutObject","s3:DeleteObject","s3:AbortMultipartUpload","s3:ListMultipartUploadParts"],"Resource":["arn:aws:s3:::$bucket/*"]}
]}
JSON
mc admin policy create local "$policy" /mc/policy.json >/dev/null

# Attaching an attached policy is an error: what proves it is that the account
# reaches its bucket.
mc admin policy attach local "$policy" --user "$access" >/dev/null 2>&1 || true
printf '%s\n%s\n' "$access" "$secret" | mc --config-dir /mc/app alias set app http://minio:9000 >/dev/null
mc --config-dir /mc/app ls "app/$bucket" >/dev/null
echo "bucket $bucket and its account are ready"
