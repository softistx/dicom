# @softistx/dicom

Server helpers for DICOM imaging in the house stack: study tickets, the worklist helper and the typed "images received" consumer. Part of [softistx/dicom](https://github.com/softistx/dicom).

Guides: [tickets](https://github.com/softistx/dicom/blob/main/docs/tickets.md), [BFF relay](https://github.com/softistx/dicom/blob/main/docs/bff-relay.md), [worklist](https://github.com/softistx/dicom/blob/main/docs/worklist.md), [events](https://github.com/softistx/dicom/blob/main/docs/events.md), [import](https://github.com/softistx/dicom/blob/main/docs/import.md), [deploy](https://github.com/softistx/dicom/blob/main/docs/deploy.md) and [troubleshooting](https://github.com/softistx/dicom/blob/main/docs/troubleshooting.md). Releases follow semver from 1.0.

## Tickets

```ts
import { createDicomClient } from '@softistx/dicom';

const dicom = createDicomClient({
	baseUrl: 'https://dicom.internal',
	token: () => getMachineToken(), // Clavix client credentials, scopes dicom:tickets (tickets), dicom:import (imports)
});

const { ticket, ticketId, expiresAt } = await dicom.createTicket({
	organizationId,
	scope: 'view',
	studyInstanceUids: [study, ...priors], // 1 to 10
	subject: { kind: 'staff', id: userId },
	ttlSeconds: 300, // default 300, at most 900
});
await dicom.revokeTicket(ticketId); // idempotent
```

A refusal throws `DicomError` with the server's `code` (`ticket.request`, `ticket.ttl`, ...) and `status`; a request that breaks the limits is refused before it is sent.

## BFF relay

```ts
import { createDicomRelay } from '@softistx/dicom';

const relay = createDicomRelay({
	baseUrl: 'http://dicom-server:3000',
	mountPrefix: '/api/dicom', // where this route is mounted in your app
});

// In a resource route, after your own session check:
export async function loader({ request }: { request: Request }) {
	await requireSession(request);
	return relay(request); // X-Dicom-Ticket in, DicomTicket out, streamed
}
```

The relay forwards `GET` to `dicom-server /v1/dicomweb/*` with `Authorization: DicomTicket`, passes `Accept` and `Range`, never forwards cookies, streams both ways, relays `401`, `403` and `404` unchanged, and rewrites the retrieve links of metadata to your mount prefix. See [docs/bff-relay.md](https://github.com/softistx/dicom/blob/main/docs/bff-relay.md).

## Worklist

```ts
import {
	cancelWorklistItem,
	DicomServerError,
	publishWorklistItem,
} from '@softistx/dicom';

const server = {
	baseUrl: 'http://dicom-server:3000',
	token: () => getMachineToken(), // a Clavix machine token, scope `dicom:worklist`
};

const { studyInstanceUid } = await publishWorklistItem(server, {
	organizationId: 'org-1',
	accessionNumber: 'ACC-2026-0001',
	patient: { id: 'P-1', issuer: 'hospital', familyName: 'Doe', givenName: 'Jane', birthDate: '1980-02-03', sex: 'F' },
	procedure: { code: 'CT-CHEST', description: 'CT chest' },
	modality: 'CT',
	scheduledStart: '2026-12-15T09:30',
	priority: 'routine',
	requestingPhysician: 'Roe^Richard',
});

await cancelWorklistItem(server, 'ACC-2026-0001', { organizationId: 'org-1' });
```

- Publishing is idempotent: the same accession number again replaces the entry (one entry, the same `studyInstanceUid`).
- An accession number must be a DICOM SH of at most 16 printable ASCII characters (no backslash, no surrounding space); `isAccessionNumber()` and `assertAccessionNumber()` check it, and both functions throw `InvalidAccessionNumberError` before any call. `isPlainDicomText()` checks the character rule alone (printable ASCII, no backslash), for a text attribute of another length.
- A refusal is a `DicomServerError` with the server's stable `code`, for example `worklist.conflict` (the number belongs to another organisation, or another study UID is given).

## Imports

```ts
import { createDicomClient, importUploadRequest } from '@softistx/dicom';

// `dicom` is the client above; its token needs the scope `dicom:import`.
const start = await dicom.imports.start({ organizationId, subject: userId });

// In the relay route that receives the browser's upload (the ticket authorises it, no machine token):
const upload = importUploadRequest('http://dicom-server:3000', start);
await fetch(upload.url, { method: upload.method, headers: upload.headers, body: request.body, duplex: 'half' });

const state = await dicom.imports.get(start.importId, { organizationId }); // poll until status is 'parsed'
await dicom.imports.commit(start.importId, {
	studyInstanceUids: state.studies.map((study) => study.studyInstanceUid),
	patient: { id: 'P-1', issuer: 'hospital' },
});
await dicom.imports.abort(start.importId); // instead of commit: removes everything held
```

- `start`, `get`, `commit` and `abort` need the machine scope `dicom:import`; the upload needs only the import ticket.
- Only the machine client that created an import can `get`, `commit` or `abort` it. Pass `{ organizationId }` as the last argument of those three to also hold it to the organisation of creation: another one gets `import.not-found`. See [who may use an import](https://github.com/softistx/dicom/blob/main/docs/import.md#who-may-use-an-import).
- A refusal throws `DicomError` with the server's `code` (`import.not-found`, `import.state`, `import.busy`, ...) and `status`. See [docs/import.md](https://github.com/softistx/dicom/blob/main/docs/import.md).

## Dose reports

```ts
import { consumeDoseReport } from '@softistx/dicom';

// `queue` is your @softistx/redis binding of the `dicom-dose-report` queue.
consumeDoseReport(queue, async (event) => {
	// event: { eventId, studyInstanceUid, accessionNumber, organizationId | null, modality,
	//          ctdiVolMaxMGy, dlpTotalMGyCm, dapTotalGyCm2, fluoroscopyTimeSeconds,
	//          irradiationEvents: [{ uid, acquisitionType, ctdiVolMGy, dlpMGyCm, dapGyCm2 }],
	//          deviceSerial, reportedAt }
	await saveDose(event);
});
```

- One event per study that holds a Radiation Dose SR, sent after the study's own "images received" event. A study without one has no event: treat the absence as "no dose data".
- Units are fixed by the names (mGy, mGy.cm, Gy.cm2, seconds); a value the report lacks is `null`. The number of exposures is `irradiationEvents.length`.
- Delivery is at least once and the `eventId` is stable for one report: deduplicate on it. A replaced or added report gives a new event for the same study.
- `isDoseReportEvent()` checks a payload; a payload that does not match throws, so the job is retried and then fails visibly.

## Images received

```ts
import { consumeStudyReceived } from '@softistx/dicom';

// `queue` is your @softistx/redis binding of the `dicom-study-received` queue.
consumeStudyReceived(queue, async (event) => {
	// event: { eventId, source, studyInstanceUid, accessionNumber, organizationId | null,
	//          instanceCount, update, receivedAt, dicomPatient, ... }
	await markImagesAvailable(event);
});
```

- A study is announced once it has been quiet for the configured period; `update: true` marks a later event for the same study (more instances arrived).
- Delivery is at least once: make the handler idempotent (deduplicate on `eventId`).
- A payload that does not match the contract throws, so the job is retried and then fails visibly.
