# @softistx/dicom

## 1.2.0

### Minor Changes

- [#75](https://github.com/softistx/dicom/pull/75) [`a20e523`](https://github.com/softistx/dicom/commit/a20e5232dddd204640cc76bd351713c5bbaf0672) Thanks [@SteveGT96](https://github.com/SteveGT96)! - Bind each import to the machine client that created it: `GET`, `commit` and `DELETE` from another client now answer `404 import.not-found`. The three calls also accept `?organizationId=` and answer the same 404 for another organisation; `imports.get`, `commit` and `abort` take it as an optional last argument (`{ organizationId }`). Imports staged before the upgrade have no recorded client and can no longer be used: create them again.

- [#75](https://github.com/softistx/dicom/pull/75) [`a20e523`](https://github.com/softistx/dicom/commit/a20e5232dddd204640cc76bd351713c5bbaf0672) Thanks [@SteveGT96](https://github.com/SteveGT96)! - `isPlainDicomText()` is exported: the character rule of a DICOM text value (printable ASCII, no backslash).

## 1.1.0

### Minor Changes

- [#63](https://github.com/softistx/dicom/pull/63) [`2d11b0b`](https://github.com/softistx/dicom/commit/2d11b0b484113e56f7e5aa3bf1895fbc62c5149f) Thanks [@SteveGT96](https://github.com/SteveGT96)! - Add a typed client for dicom-server's `/v1/imports` staging API: `createDicomClient().imports` with `start`, `get`, `commit` and `abort`, and `importUploadRequest()` to build the streamed archive upload (URL and `ImportTicket` header). The docs name the `dicom:import` scope and the errors a consumer can hit.

## 1.0.0

### Major Changes

- [#46](https://github.com/softistx/dicom/pull/46) [`b7da2de`](https://github.com/softistx/dicom/commit/b7da2de57d07d44a1a12f9c52aad14338b6a7568) Thanks [@SteveGT96](https://github.com/SteveGT96)! - 1.0: the first stable release. The contract (tickets, DICOMweb relay, worklist, import, "images received" and dose events) is complete, documented in `docs/` and covered by the compose end-to-end suites. Breaking changes follow semver from here.

### Minor Changes

- [#46](https://github.com/softistx/dicom/pull/46) [`b7da2de`](https://github.com/softistx/dicom/commit/b7da2de57d07d44a1a12f9c52aad14338b6a7568) Thanks [@SteveGT96](https://github.com/SteveGT96)! - Add `createDicomRelay`, the DICOMweb relay of a BFF route: it reads `X-Dicom-Ticket`, forwards GET to `dicom-server /v1/dicomweb/*` with `Authorization: DicomTicket`, streams the answer, never forwards cookies, and rewrites the retrieve links of metadata to the route's mount prefix.

- [#46](https://github.com/softistx/dicom/pull/46) [`b7da2de`](https://github.com/softistx/dicom/commit/b7da2de57d07d44a1a12f9c52aad14338b6a7568) Thanks [@SteveGT96](https://github.com/SteveGT96)! - Add the typed consumer of the RDSR dose event: `DoseReportEvent`, `DoseIrradiationEvent`, `DOSE_REPORT_QUEUE` (`dicom-dose-report`), `isDoseReportEvent()` and `consumeDoseReport()`.

- [#46](https://github.com/softistx/dicom/pull/46) [`b7da2de`](https://github.com/softistx/dicom/commit/b7da2de57d07d44a1a12f9c52aad14338b6a7568) Thanks [@SteveGT96](https://github.com/SteveGT96)! - Add the typed consumer of the "images received" event: `StudyReceivedEvent`, `STUDY_RECEIVED_QUEUE`, `isStudyReceivedEvent()` and `consumeStudyReceived()`.

- [#46](https://github.com/softistx/dicom/pull/46) [`b7da2de`](https://github.com/softistx/dicom/commit/b7da2de57d07d44a1a12f9c52aad14338b6a7568) Thanks [@SteveGT96](https://github.com/SteveGT96)! - Add `createDicomClient` with `createTicket` and `revokeTicket`.

- [#46](https://github.com/softistx/dicom/pull/46) [`b7da2de`](https://github.com/softistx/dicom/commit/b7da2de57d07d44a1a12f9c52aad14338b6a7568) Thanks [@SteveGT96](https://github.com/SteveGT96)! - Add `publishWorklistItem()`, `cancelWorklistItem()` and the accession-number validator (`isAccessionNumber()`, `assertAccessionNumber()`, `InvalidAccessionNumberError`).

### Patch Changes

- [#46](https://github.com/softistx/dicom/pull/46) [`b7da2de`](https://github.com/softistx/dicom/commit/b7da2de57d07d44a1a12f9c52aad14338b6a7568) Thanks [@SteveGT96](https://github.com/SteveGT96)! - Document the CD and zip import served by `dicom-server` (`POST /v1/imports`, a streamed `PUT` with an upload ticket, a study summary for the identity check, `commit` with the patient rewrite and a `dicom-study-received` event with `source: "import"`, `DELETE`) in the contract.

- [#46](https://github.com/softistx/dicom/pull/46) [`b7da2de`](https://github.com/softistx/dicom/commit/b7da2de57d07d44a1a12f9c52aad14338b6a7568) Thanks [@SteveGT96](https://github.com/SteveGT96)! - Scaffold the packages: empty shells, nothing to use yet.

- [#46](https://github.com/softistx/dicom/pull/46) [`b7da2de`](https://github.com/softistx/dicom/commit/b7da2de57d07d44a1a12f9c52aad14338b6a7568) Thanks [@SteveGT96](https://github.com/SteveGT96)! - Document how `dicom-server` handles a StudyInstanceUID shared by two patients: an import remaps the colliding Study, Series and SOP UIDs on commit (the originals stay in the Original Attributes Sequence, the answer, status and event carry the new UID), the gateway and the transcoder answer `409 study.ambiguous` when several studies match, the worklist answers `409 worklist.study-conflict` for a UID held by another patient, and an importing mark keeps the follower from announcing a half-imported study as `source: "modality"`.
