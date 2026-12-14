#!/usr/bin/env bash
# Runs before Orthanc starts (BEFORE_ORTHANC_STARTUP_SCRIPT): the container
# refuses to start without real credentials, so a missing value never means an
# open or default-password Orthanc.
set -o errexit -o nounset

fail() { echo "FATAL: $1" >&2; exit 78; }

[[ "${ORTHANC_REST_USER:-}" =~ ^[A-Za-z0-9._-]{3,64}$ ]] || fail "ORTHANC_REST_USER must be 3-64 characters of [A-Za-z0-9._-]"
[[ "${ORTHANC_REST_PASSWORD:-}" =~ ^[A-Za-z0-9._~+=-]{24,128}$ ]] || fail "ORTHANC_REST_PASSWORD must be 24-128 characters of [A-Za-z0-9._~+=-]"
[[ "${ORTHANC_REST_PASSWORD}" != "${ORTHANC_REST_USER}" ]] || fail "ORTHANC_REST_PASSWORD must differ from the user"
[[ "${S3_ACCESS_KEY:-}" =~ ^[A-Za-z0-9._-]+$ ]] || fail "S3_ACCESS_KEY is missing or has unsafe characters"
[[ "${S3_SECRET_KEY:-}" =~ ^[A-Za-z0-9._~+=/-]{8,}$ ]] || fail "S3_SECRET_KEY is missing or too short"
[[ -n "${S3_BUCKET:-}" && -n "${S3_ENDPOINT:-}" && -n "${S3_REGION:-}" ]] || fail "S3_BUCKET, S3_ENDPOINT and S3_REGION are required"
[[ "${ORTHANC_AET:-}" =~ ^[A-Za-z0-9_.-]{1,16}$ ]] || fail "ORTHANC_AET must be 1-16 characters"
[[ "${ACCEPTED_AE_TITLES:-}" == "{"* ]] || fail "ACCEPTED_AE_TITLES must be a JSON object of the accepted AE titles (DicomModalities) ({} accepts none)"
# Valid JSON too, or Orthanc dies at startup with a parse error far from here.
printf '%s' "${ACCEPTED_AE_TITLES}" | python3 -c 'import json, sys; assert isinstance(json.load(sys.stdin), dict)' 2>/dev/null \
  || fail "ACCEPTED_AE_TITLES is not valid JSON (an object of name: [AET, host, port])"
