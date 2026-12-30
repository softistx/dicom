# HTJ2K transcoding

`dicom-server` can keep a lossless HTJ2K copy of the frames of a received study, so a viewer that asks for HTJ2K gets a smaller, progressively decodable frame. The originals stay in Orthanc and are never replaced.

## How it works

1. When the "images received" event of a study fires (`dicom-study-received`, see the events guide), `dicom-server` also queues one job on its own queue, `dicom-htj2k-transcode`. The job id is the study UID plus its instance count, so a repeated event for the same content queues nothing new, and a study that grew is transcoded again (frames already stored are reused).
2. The worker reads each frame from Orthanc and encodes it with OpenJPH's `ojph_compress` (reversible, RPCL), one subprocess per frame. Frames are written to your bucket through `@softistx/s3` under `htj2k/<encoder id>/<study UID>/…`. The encoder id carries the OpenJPH version, so an upgrade never mixes bytes.
3. A manifest is written last. A study without a manifest is not transcoded as far as the gateway is concerned.
4. A WADO-RS frame request is served from the store only when all of these hold: its `Accept` header lists HTJ2K first (`transfer-syntax=1.2.840.10008.1.2.4.201`, `.202` or `.203`, media type `image/jphc` or `application/octet-stream`), it carries no `Range`, and the manifest holds that instance and frame. Anything else is served from Orthanc exactly as before. The gateway keeps a short in-memory cache of manifests (15 s). The frames asked for are checked to exist before the answer starts, then read and sent one at a time, so a request holds one frame in memory however many it names (the answer is chunked, without a `Content-Length`). A frame that disappears while its answer is being sent cuts the answer off; the next request is served from Orthanc.

Instances the job does not transcode stay as stored and are listed in the manifest with the reason: an already compressed source, a colour model it does not handle, samples that do not fit their declared bit depth.

## Limits

| Variable | Default | Meaning |
|---|---|---|
| `HTJ2K_ENABLED` | `true` | turn the job and the serving off |
| `HTJ2K_COMPRESS_BIN` | `/usr/local/bin/ojph_compress` | the pinned encoder |
| `HTJ2K_CONCURRENCY` | `2` (compose: `1`) | frames encoded at once, process-wide |
| `HTJ2K_FRAME_TIMEOUT_MS` | `60000` | one frame; the subprocess is killed past it |
| `HTJ2K_JOB_TIMEOUT_MS` | `3600000` | one study; the job is aborted and retried later |
| `HTJ2K_CPU_SECONDS` | `120` | `ulimit -t` per subprocess |
| `HTJ2K_MEMORY_MB` | `1024` (compose: `768`) | `ulimit -v` per subprocess |
| `HTJ2K_NICE` | `10` | `nice` increment per subprocess |
| `HTJ2K_TMP_DIR` | `/tmp` | where one frame's raw samples live while encoding; removed after |

The worker runs one study at a time; a failed job is retried up to three times with a 30 s backoff.

## Metrics

On `/metrics`: `dicom_htj2k_jobs_total{outcome="done|failed"}`, `dicom_htj2k_frames_total{result="encoded|reused|failed"}`, `dicom_htj2k_requests_total{result="served|miss|error"}`, and the gauges `dicom_htj2k_jobs_queued` and `dicom_htj2k_jobs_active`.

## Troubleshooting

- **A viewer gets the original frames.** The study was not transcoded yet (check `dicom_htj2k_jobs_queued`), the request had a `Range` header, or the instance is listed as skipped in the manifest.
- **Jobs fail and retry with `timeout`, or Orthanc errors.** A timeout or an Orthanc 5xx fails the job, which is retried (never skipped for good). Raise `HTJ2K_FRAME_TIMEOUT_MS` or `HTJ2K_CPU_SECONDS` for very large frames.
- **An instance is skipped with `encode-failed`.** The encoder refused its pixels (or was killed by `HTJ2K_MEMORY_MB`; raise it).
