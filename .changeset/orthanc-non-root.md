---
"@softistx/dicom-server": patch
---

The deploy kit runs Orthanc as uid 1000 with every capability dropped, and `worklists-init` hands an existing index volume to that uid. Take the new `deploy/` files together with the new images: the new compose file does not work with an older Orthanc image.
