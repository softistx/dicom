---
"@softistx/dicom-server": minor
---

Transcode stable studies to HTJ2K in the background and serve the stored frames to WADO-RS requests that accept HTJ2K. Bounded in concurrency, CPU time, memory, priority and time; the encoder (OpenJPH 0.33.0) is pinned in the image. New `HTJ2K_*` settings and `dicom_htj2k_*` metrics.
