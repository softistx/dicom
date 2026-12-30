# Importing prior studies from a CD or a zip

A patient brings a CD or a zip of an outside exam. The browser uploads it through your app; `dicom-server` reads it into quarantine, shows what it holds for your identity check, and only then stores the chosen studies in Orthanc under the patient you confirm.

```
POST /v1/imports            (machine token, dicom:import)  → importId, uploadTicket, limits
PUT  /v1/imports/{id}/content   (ImportTicket, via your relay, streamed zip)
GET  /v1/imports/{id}       → status, studies summary, errors, skipped
POST /v1/imports/{id}/commit    { studyInstanceUids, patient: { id, issuer } }
DELETE /v1/imports/{id}     abort and remove everything
```

## Client

`@softistx/dicom` wraps these calls. The client needs a Clavix machine token with the scope **`dicom:import`** (the upload itself needs no token, only the import ticket).

```ts
import { createDicomClient, importUploadRequest } from '@softistx/dicom';

const dicom = createDicomClient({
	baseUrl: 'http://dicom-server:3000',
	token: () => getMachineToken(), // scope dicom:import
});

const start = await dicom.imports.start({ organizationId, subject: userId });
// { importId, uploadTicket, expiresAt, maxBytes, maxFiles }

// Your relay streams the browser's archive; importUploadRequest gives the URL and header.
const upload = importUploadRequest('http://dicom-server:3000', start);
await fetch(upload.url, { method: upload.method, headers: upload.headers, body: request.body, duplex: 'half' });

const scope = { organizationId }; // the signed-in user's organisation, from your session
const state = await dicom.imports.get(start.importId, scope); // status 'uploading' | 'parsed' | 'failed'
const result = await dicom.imports.commit(
	start.importId,
	{ studyInstanceUids: ['1.2.840.1'], patient: { id: 'P-1', issuer: 'hospital' } },
	scope,
);
await dicom.imports.abort(start.importId, scope); // the alternative to commit
```

Every refusal throws `DicomError` with the server's `code` and `status` (the table below). `subject` is a string, 1 to 256 characters.

## Who may use an import

- **The client that created it.** The server records the machine token's `client_id` at creation. `GET`, `commit` and `DELETE` from any other client answer `404 import.not-found`, exactly as for an id that does not exist. Use the same Clavix client for the four calls; an import whose client was replaced is purged with the others.
- **The organisation you name.** Add `?organizationId=` to `GET`, `commit` and `DELETE` (the `scope` argument of the client above). A value other than the one of creation answers the same 404. The parameter is optional.

`dicom-server` cannot prove which organisation a caller acts for: a Clavix machine token carries no organisation, so `organizationId`, at creation and later, is your app's own statement. The client check is the only one the server makes by itself. If your app serves several organisations, take `organizationId` from the signed-in user's session, never from the browser's request, and send it on every call: that is what keeps one organisation from reading another's import through your app.

An import staged by a server older than this rule has no recorded client: nobody can upload to it, read it, commit it or delete it, and it is purged after `IMPORT_RETENTION_SECONDS`. Create it again.

## Flow

```ts
// 1. Your API (machine token with dicom:import)
const start = await fetch(`${dicomServer}/v1/imports`, {
	method: 'POST',
	headers: { authorization: `Bearer ${await getMachineToken()}`, 'content-type': 'application/json' },
	body: JSON.stringify({ organizationId, subject: userId }),
}).then((r) => r.json()); // { importId, uploadTicket, expiresAt, maxBytes, maxFiles }

// 2. Your BFF relays the browser's upload, streamed (no multipart, no base64, no buffering)
export async function action({ request, params }: ActionFunctionArgs) {
	await requireSession(request);
	return fetch(`${dicomServer}/v1/imports/${params.importId}/content`, {
		method: 'PUT',
		headers: { authorization: `ImportTicket ${uploadTicketFor(params.importId)}` },
		body: request.body,
		duplex: 'half',
	});
}

// 3. Your API polls GET /v1/imports/{id}?organizationId=… until status is "parsed", shows `studies`
//    (what the CD says: dicomPatient, date, modalities, count) for the identity check,
//    then commits the studies the user confirmed under the patient they chose:
const query = new URLSearchParams({ organizationId });
await fetch(`${dicomServer}/v1/imports/${importId}/commit?${query}`, {
	method: 'POST',
	headers: { authorization: `Bearer ${await getMachineToken()}`, 'content-type': 'application/json' },
	body: JSON.stringify({ studyInstanceUids, patient: { id: 'P-1', issuer: 'hospital' } }),
});
```

The upload ticket (`<importId>.<secret>`) is valid for one upload and `IMPORT_TICKET_TTL_SECONDS` (default 1 h). A wrong or missing ticket and an unknown import answer the same `401 import.ticket`, so a caller learns nothing about which imports exist.

## What commit does

- Rewrites the Patient ID and the Issuer of Patient ID to the identity you give; the values they replace are kept in the Original Attributes Sequence. Nothing else about the patient changes: the Patient's Name, Birth Date and Sex stay as the CD or zip carries them, so compare them with your record during the identity check, before you commit, and show the person importing that the stored study keeps the outside names.
- Remaps a study UID that Orthanc already holds for another patient id. Orthanc keys a study by patient id and UID, but the gateway and the transcoder find a study by its UID alone, so two patients must not share one. The commit generates a new Study UID, new Series UIDs and new SOP Instance UIDs under `DICOM_UID_ROOT`, consistent across the import and the same on a retry; the originals go in the Original Attributes Sequence. The answer, the status and the event carry the new `studyInstanceUid`, and the answer and status add `originalStudyInstanceUid`.
- Marks each study as importing in Redis (a 30-minute TTL, twice the commit timeout) before its first instance is posted, so the modality-side follower does not announce a half-stored study as `source: "modality"`. Each posted instance refreshes it. The commit clears the mark after its own event, and on failure (a study left half stored by a failed commit is then announced as a modality study once Orthanc finds it stable; send the commit again to finish it).
- A remap rewrites only each instance's own UIDs. References to the old UIDs inside sequences keep the original values: Structured Reports (SR) and Key Object Selections (KO), in their evidence and content trees; Presentation States (PR), in their referenced series and images; segmentations (SEG), in their source images; RT structure sets, plans and doses (RT); and the source or referenced image sequences of derived images. After a remap a viewer may not link such an object to its images (a missing overlay or annotation, a key image that does not open); the images themselves are complete. This only happens to a study whose UID Orthanc already holds for another patient.
- Stores one study UID for one commit at a time: a Redis lock on the original study UID is held from the check for another patient to the last post, so two imports of one CD for two patients cannot both keep its UID. Another commit waits up to 10 seconds, then answers `409 import.busy`; send it again later. The lease is 30 minutes: a commit whose process died holds its study UIDs until then, and a study whose posts last longer loses the protection (a warning is logged). The lock covers imports only: a study arriving from a modality at that moment is not serialised with them.
- Stores the chosen studies in Orthanc, and emits `dicom-study-received` with `source: "import"` and the `importId` ([events guide](./events.md)). The answer is `{ studies: [{ studyInstanceUid, instanceCount, event: "emitted" | "unchanged" }] }`.
- Discards what was not chosen. A commit that failed part-way can be sent again; a committed import answers the same result.
- An import not committed is purged `IMPORT_RETENTION_SECONDS` (24 h) after its creation, whatever its state.

## Limits and what is skipped

Caps apply to the unpacked content and are enforced while streaming, so a zip bomb or a lying header stops at the cap: 4 GiB (`IMPORT_MAX_BYTES`), 50 000 files (`IMPORT_MAX_FILES`), 256 MiB per instance (`IMPORT_MAX_INSTANCE_BYTES`). `skipped` counts what was left out: `directory`, `symlink`, `unsafeName`, `encrypted`, `oversized`, `notDicom`, `dicomdir`, `unsupported`, `duplicate`, `corrupt`. A study whose instances name more than one patient id is listed in `errors` as `import.patient-mismatch` and cannot be chosen.

The upload is spooled to the folder `IMPORT_TMP_DIR`. The compose kit gives it its own volume (`dicom-import`, mounted at `/import`); never point it at a memory-backed folder, since a 4 GiB archive would count against the container's memory limit.

## Errors

| Status | Code | Meaning |
|---|---|---|
| 400 | `import.request` | the body is not valid |
| 401 | `import.ticket`, `import.ticket-expired` | the upload ticket is wrong, missing or expired (or the import is unknown to the caller) |
| 404 | `import.not-found` | no such import, or one created by another client or for another organisation |
| 409 | `import.state` | the import is not in a state that allows this (for example a commit before `parsed`) |
| 409 | `import.busy` | the import is being committed, or another commit is storing a study with the same UID; retry later |
| 409 | `import.aborted` | the import was aborted |
| 413 | `import.too-large` | the archive passed `maxBytes` |
| 422 | `import.unreadable` | not a readable archive of DICOM files |
| 422 | `import.unknown-study` | a chosen study UID is not in the import |
| 422 | `import.patient-mismatch` | a chosen study names several patient ids |
| 502 | `import.upstream` | Orthanc did not take the studies; send the commit again |
| 503 | `import.unavailable` | the import could not be stored; try again |
