---
"@softistx/dicom-server": patch
---

Two commits can no longer store one study UID for two patients: a Redis lock on the original UID is held from the check to the last instance posted, and a commit that cannot take it answers `409 import.busy`. The DICOMweb gateway now sees a second holder of a study UID at once; only frame requests may use a lookup, up to one second old.
