---
"@softistx/dicom": patch
---

Document how `dicom-server` handles a StudyInstanceUID shared by two patients: an import remaps the colliding Study, Series and SOP UIDs on commit (the originals stay in the Original Attributes Sequence, the answer, status and event carry the new UID), the gateway and the transcoder answer `409 study.ambiguous` when several studies match, the worklist answers `409 worklist.study-conflict` for a UID held by another patient, and an importing mark keeps the follower from announcing a half-imported study as `source: "modality"`.
