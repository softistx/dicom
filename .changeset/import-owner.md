---
"@softistx/dicom": minor
"@softistx/dicom-server": minor
---

Bind each import to the machine client that created it: `GET`, `commit` and `DELETE` from another client now answer `404 import.not-found`. The three calls also accept `?organizationId=` and answer the same 404 for another organisation; `imports.get`, `commit` and `abort` take it as an optional last argument (`{ organizationId }`). Imports staged before the upgrade have no recorded client and can no longer be used: create them again.
