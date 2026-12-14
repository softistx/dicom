# Modality Worklist

Your API publishes the exams to do; Orthanc's worklist plugin answers the modalities' queries (C-FIND) from them, so the device shows the patient and the exam instead of a typed name. The accession number ties the images back to the order.

## Publish and cancel

```ts
import { cancelWorklistItem, publishWorklistItem } from '@softistx/dicom';

const server = {
	baseUrl: 'http://dicom-server:3000',
	token: () => getMachineToken(), // Clavix machine token, scope dicom:worklist
};

const { studyInstanceUid } = await publishWorklistItem(server, {
	organizationId: 'org-1',
	accessionNumber: 'ACC-2026-0001',
	patient: { id: 'P-1', issuer: 'hospital', familyName: 'Doe', givenName: 'Jane', birthDate: '1980-02-03', sex: 'F' },
	procedure: { code: 'CT-CHEST', description: 'CT chest' },
	modality: 'CT',
	stationAeTitle: 'CT1', // optional: omitted, any station may query it
	scheduledStart: '2026-12-15T09:30', // local wall clock, never converted
	priority: 'routine', // 'urgent' | 'stat'
	requestingPhysician: 'Roe^Richard',
});

await cancelWorklistItem(server, 'ACC-2026-0001', { organizationId: 'org-1' });
```

- **Idempotent.** The same accession number replaces the entry and keeps its `studyInstanceUid` (generated under `DICOM_UID_ROOT` when you give none). Store the returned UID with your order.
- **Accession numbers are yours.** A DICOM SH of at most 16 printable ASCII characters, no backslash, no surrounding space. `isAccessionNumber()` and `assertAccessionNumber()` check it; the helpers throw `InvalidAccessionNumberError` before any call.
- **One entry per accession number, one organisation.** A number that belongs to another organisation, or a different study UID for an existing entry, is `409 worklist.conflict`. A `studyInstanceUid` you choose that Orthanc already holds for another patient id is `409 worklist.study-conflict`; leave it out and the server generates a free one. Cancel needs `organizationId`; another organisation's entry is a `409`.
- **Cancel is idempotent** (204 even when the entry is gone).
- Entries are small files in the `orthanc-worklists` volume that Orthanc reads; writes are atomic (a temporary file, then a rename), and a leftover from a crash is swept at start.

## Field limits

Text fields are 1 to 64 characters (procedure code 16, `organizationId` 128), with no backslash and no control character; names may not hold `^` or `=`; `modality` is two capital letters; `sex` is `M`, `F` or `O`; `birthDate` is `YYYY-MM-DD`; `stationAeTitle` is at most 16 characters. Unknown fields are refused.

## Errors

| Status | Code | Meaning |
|---|---|---|
| 400 | `worklist.invalid-accession` | the path's accession number is not a valid SH |
| 400 | `worklist.invalid` | a field is refused; `fields` lists the paths (never the values), or path and body numbers differ |
| 409 | `worklist.conflict` | the number belongs to another organisation, or the study UID differs |
| 409 | `worklist.study-conflict` | the study UID you chose exists in Orthanc for another patient |
| 503 | `worklist.unavailable` | the volume cannot be written (check the volume's owner: `worklists-init` fixes it at start) |
| 401, 403 | machine-token codes | see [troubleshooting](./troubleshooting.md) |

In the helpers these are `DicomServerError` with `code` and `status`.

## Matching the images back

A study sent by a modality for a worklist entry carries its accession number. The "images received" event ([events guide](./events.md)) then holds `accessionNumber` and the entry's `organizationId`, so your consumer can match the exam without a patient lookup.
