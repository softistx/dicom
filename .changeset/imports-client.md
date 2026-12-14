---
"@softistx/dicom": minor
---

Add a typed client for dicom-server's `/v1/imports` staging API: `createDicomClient().imports` with `start`, `get`, `commit` and `abort`, and `importUploadRequest()` to build the streamed archive upload (URL and `ImportTicket` header). The docs name the `dicom:import` scope and the errors a consumer can hit.
