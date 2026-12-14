---
"@softistx/dicom-viewer": minor
---

Key images and read-only mode. `onKeyImage` now receives the key image's window (`windowCenter`, `windowWidth`) and `image`, a PNG `Blob` of the rendered viewport with its annotations. New `onRequestDownload(studyInstanceUid)` shows a Download action that hands the study to the host, which mints the `download` ticket. `readOnly` hides every editing tool and the key-image star; a read-only badge shows over the image on a phone. `KeyImage` gains required fields, so a host typing its own handler must accept them. New messages: `keyImageFailed`, `download`, `downloadFailed`.
