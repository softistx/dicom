#!/usr/bin/env bash
# Container healthcheck: GET /system with the REST account over /dev/tcp (the
# bundle ships neither curl nor wget). Exit 0 when Orthanc answers 200. The
# password stays out of every command line: printf is a shell builtin.
set -o errexit -o nounset -o pipefail

password="${ORTHANC_REST_PASSWORD:-}"
# A secret file wins, as in entrypoint-secrets.sh.
if [[ -n "${ORTHANC_REST_PASSWORD_FILE:-}" ]]; then
  password="$(<"$ORTHANC_REST_PASSWORD_FILE")"
fi
[[ -n "$password" ]]

token="$(printf '%s:%s' "$ORTHANC_REST_USER" "$password" | base64 -w0)"
exec 3<>/dev/tcp/127.0.0.1/8042
printf 'GET /system HTTP/1.1\r\nHost: localhost\r\nAuthorization: Basic %s\r\nConnection: close\r\n\r\n' "$token" >&3
read -r -t 4 status <&3
[[ "$status" == *' 200 '* ]]
