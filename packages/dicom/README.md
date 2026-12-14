# @softistx/dicom

Server helpers for DICOM imaging in the house stack: study tickets, the worklist helper and the typed "images received" consumer. Part of [softistx/dicom](https://github.com/softistx/dicom).

Status: scaffold, nothing is published yet. See the [plan](../../docs/plan.md).

## Tickets

```ts
import { createDicomClient } from '@softistx/dicom';

const dicom = createDicomClient({
	baseUrl: 'https://dicom.internal',
	token: () => getMachineToken(), // Clavix client credentials, scope dicom:tickets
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
