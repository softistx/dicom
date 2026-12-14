---
"@softistx/dicom": patch
---

Document the CD and zip import served by `dicom-server` (`POST /v1/imports`, a streamed `PUT` with an upload ticket, a study summary for the identity check, `commit` with the patient rewrite and a `dicom-study-received` event with `source: "import"`, `DELETE`) in the contract.
