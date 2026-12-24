---
"@softistx/dicom-viewer": patch
---

The stylesheet no longer triggers `@softistx/material`'s development warnings about the deprecated `--nxgt-skeleton-bg` and `--nxgt-state-desc-color` tokens. The dark chrome sets `--skeleton-bg` and `--state-desc-color`, and keeps the old names only as aliases of the new ones, for material 3.x.
