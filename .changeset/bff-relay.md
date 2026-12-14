---
"@softistx/dicom": minor
---

Add `createDicomRelay`, the DICOMweb relay of a BFF route: it reads `X-Dicom-Ticket`, forwards GET and HEAD to `dicom-server /v1/dicomweb/*` with `Authorization: DicomTicket`, streams the answer, never forwards cookies, and rewrites the retrieve links of metadata to the route's mount prefix.
