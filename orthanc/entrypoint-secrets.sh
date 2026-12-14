#!/usr/bin/env bash
# Runs before the image's own entrypoint: a credential given as NAME_FILE (a
# Compose or Docker secret under /run/secrets) is read into NAME, so deploy
# keeps the secrets out of the environment of `docker inspect` and of the
# compose file. The file wins over NAME. A missing or empty file stops the
# container with a message naming the variable, never its content.
set -o errexit -o nounset

for name in ORTHANC_REST_PASSWORD S3_ACCESS_KEY S3_SECRET_KEY; do
  file_var="${name}_FILE"
  path="${!file_var:-}"
  [[ -n "$path" ]] || continue
  [[ -r "$path" ]] || { echo "FATAL: ${file_var} is not a readable file" >&2; exit 78; }
  value="$(<"$path")"
  [[ -n "$value" ]] || { echo "FATAL: ${file_var} is empty" >&2; exit 78; }
  export "${name}=${value}"
done

exec /docker-entrypoint.sh "$@"
