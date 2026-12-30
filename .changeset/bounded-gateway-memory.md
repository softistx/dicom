---
"@softistx/dicom-server": patch
---

The gateway's memory no longer grows with the number of requests. Stored HTJ2K frames are read from object storage and sent one at a time (the answer is chunked, without a `Content-Length`), and at most two metadata or merged-search answers are held at once for their links to be rewritten; the others wait. An answer that stops arriving from Orthanc is a 502 after the gateway's timeout.
