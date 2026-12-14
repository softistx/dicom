# Tickets

A ticket is the short, opaque credential that lets a browser read the images of a few studies, and nothing else. Your API asks `dicom-server` for it after your own access check; your BFF relays it; the viewer sends it on every request.

```
user ──▶ your API ──(machine token, dicom:tickets)──▶ POST /v1/tickets ──▶ { ticketId, ticket }
user ◀── your BFF ◀── ticket                                             (Redis, server side)
viewer ──(X-Dicom-Ticket)──▶ BFF relay ──(Authorization: DicomTicket)──▶ /v1/dicomweb/*
```

## Issue a ticket

```ts
import { createDicomClient } from '@softistx/dicom';

const dicom = createDicomClient({
	baseUrl: 'http://dicom-server:3000',
	token: () => getMachineToken(), // Clavix client credentials, scope dicom:tickets (dicom:import for the imports, dicom:worklist for the worklist)
});

// Check the user's rights and write your own access log first, then:
const { ticket, ticketId, expiresAt } = await dicom.createTicket({
	organizationId,
	scope: 'view', // 'download' also allows the study archive
	studyInstanceUids: [current, ...priors], // 1 to 10
	subject: { kind: 'staff', id: userId },
	ttlSeconds: 300, // default 300, at most 900
});
```

Hand `ticket` to the browser (a JSON field of your own route, never a URL). Keep `ticketId` if you may revoke it.

- The ticket is bound to those studies and that scope, never to a user token. A `view` ticket cannot fetch the archive; a request for a study outside the list is refused.
- Short lifetimes are the point: the viewer asks for a new ticket when it gets a `401` (see the [viewer guide](./viewer.md)).
- `dicom-server` audits every relayed call (ticket id, subject, study, path, bytes, outcome), never the secret, a patient name or image data.

## Revoke

```ts
await dicom.revokeTicket(ticketId); // idempotent: 204 whether or not it still exists
```

A revoked ticket answers `401 ticket.revoked` at the next request. **Any holder of the `dicom:tickets` scope can revoke any ticket of the instance**: the scope is per instance, not per ticket. This is why one `dicom-server` runs per consuming app, and the scope goes to that app's API only.

## Read through the relay

Mount the relay in your BFF once ([BFF relay guide](./bff-relay.md)); the viewer does the rest. The relay is also the right place for your own rate limit and session check.

## Error codes

| Where | Status | Code | Meaning | What to do |
|---|---|---|---|---|
| `POST /v1/tickets` | 400 | `ticket.request` | body malformed, no study, more than 10, a malformed UID, unknown scope or subject | fix the request (the client refuses these before sending) |
| `POST /v1/tickets` | 400 | `ticket.ttl` | `ttlSeconds` is not an integer from 1 to 900 | send a valid value or none |
| `POST`/`DELETE /v1/tickets` | 401, 403 | machine-token codes | no token, a person's token, wrong audience, missing `dicom:tickets` | see [troubleshooting](./troubleshooting.md) |
| `/v1/dicomweb/*` | 401 | `ticket.missing` | no `Authorization: DicomTicket` header | the relay adds it from `X-Dicom-Ticket` |
| `/v1/dicomweb/*` | 401 | `ticket.invalid` | unknown ticket, or a wrong secret | ask for a new ticket |
| `/v1/dicomweb/*` | 401 | `ticket.expired` | past its lifetime | ask for a new ticket |
| `/v1/dicomweb/*` | 401 | `ticket.revoked` | revoked | ask for a new ticket (after your own check) |
| `/v1/dicomweb/*` | 403 | `ticket.scope` | study not in the ticket, or `view` ticket on the archive | issue a ticket that lists the study with the right scope |

In the client, a refusal throws `DicomError` with `code` and `status`; any other failure is `http.<status>`.
