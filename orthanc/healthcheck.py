"""Container healthcheck: GET /system with the REST account (the bundle ships
neither curl nor wget, but python3). Exit 0 when Orthanc answers 200."""

import base64
import os
import sys
import urllib.request

req = urllib.request.Request("http://127.0.0.1:8042/system")
token = base64.b64encode(f"{os.environ['ORTHANC_REST_USER']}:{os.environ['ORTHANC_REST_PASSWORD']}".encode()).decode()
req.add_header("Authorization", f"Basic {token}")
try:
    with urllib.request.urlopen(req, timeout=4) as res:
        sys.exit(0 if res.status == 200 else 1)
except Exception:
    sys.exit(1)
