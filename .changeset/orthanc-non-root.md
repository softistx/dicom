---
"@softistx/dicom-server": patch
---

The deploy kit runs Orthanc as uid 1000 with every capability dropped, and `worklists-init` hands an existing index volume to that uid. Its healthcheck is now a `/dev/tcp` probe (`healthcheck.sh`, no Python), defined by the image; a compose file that still names `healthcheck.py` reports Orthanc unhealthy. Take the new `deploy/` files together with the new images: the new compose file does not work with an older Orthanc image.
