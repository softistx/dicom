---
'@softistx/dicom-server': patch
---

The deploy kit no longer gives Orthanc and `dicom-server` MinIO's root account: `minio-init` creates an account allowed the bucket only. Take the new `deploy/` files (with `minio-init.sh`). An existing secrets folder keeps working, with a warning; run `make-secrets.ts` (`bun make-secrets.ts <folder>`) on it again and recreate the stack to move to the new account.
