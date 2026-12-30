---
"@softistx/dicom-server": patch
---

The deploy kit's secrets script is no longer a shell script: it is now `make-secrets.ts`, with the same files, values and permissions: run `bun deploy/make-secrets.ts <folder>` (as root on a host). Without Bun on the host, run it in the `dicom-server` or `oven/bun` image as root, with the secrets folder and the script mounted (docs/deploy.md, "Without Bun on the host"). The script needs nothing but Bun, and no longer `openssl`. When it rewrites the two `s3_*` files that held MinIO's root account, it sets them to 0600 first.
