"""Container healthcheck: GET /system with the REST account (the bundle ships
neither curl nor wget, but python3). Exit 0 when Orthanc answers 200."""

import base64
import os
import sys
import urllib.request

password = os.environ.get("ORTHANC_REST_PASSWORD")
password_file = os.environ.get("ORTHANC_REST_PASSWORD_FILE")
if password_file:  # a secret file wins, as in entrypoint-secrets.sh
    try:
        with open(password_file) as fp:
            password = fp.read().rstrip("\n")
    except OSError:
        sys.exit(1)
if not password:
    sys.exit(1)

req = urllib.request.Request("http://127.0.0.1:8042/system")
token = base64.b64encode(f"{os.environ['ORTHANC_REST_USER']}:{password}".encode()).decode()
req.add_header("Authorization", f"Basic {token}")
try:
    with urllib.request.urlopen(req, timeout=4) as res:
        sys.exit(0 if res.status == 200 else 1)
except Exception:
    sys.exit(1)
