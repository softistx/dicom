---
"@softistx/dicom-server": patch
---

A UID lookup or an instance store that Orthanc does not answer in time is now reported as a timeout, so the DICOMweb gateway answers `504 dicomweb.timeout` rather than `502` when a study lookup times out. A lookup answer that cannot be read is no longer an unhandled error: the gateway answers `502 dicomweb.upstream`, and an import commit `502 import.upstream` (before, `503 import.unavailable`). A search over the ticket's studies that ends in `409` or `502` is audited with `outcome: "error"`, no longer `complete`.
