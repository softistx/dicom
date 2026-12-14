# The BFF relay

The browser talks only to the consuming app's web back end (BFF). `createDicomRelay` from `@softistx/dicom` is the piece of that route that forwards DICOMweb calls to `dicom-server`. It takes a Fetch API `Request` and returns a `Response`, so it mounts in a React Router resource route, a Hono handler or a plain `Bun.serve`.

The route checks the user's session first. The relay never does: a ticket proves access to studies, not who the user is.

## Copy-paste example

```ts
// app/routes/api.dicom.$.ts (React Router resource route, mounted at /api/dicom/*)
import { createDicomRelay } from '@softistx/dicom';
import type { LoaderFunctionArgs } from 'react-router';

const relay = createDicomRelay({
	baseUrl: process.env.DICOM_SERVER_URL ?? 'http://dicom-server:3000',
	mountPrefix: '/api/dicom', // the DICOMweb root the viewer is given
});

export async function loader({ request }: LoaderFunctionArgs) {
	await requireSession(request); // your own session check: throws a 401 or a redirect
	return relay(request);
}
```

```ts
// Hono
app.all('/api/dicom/*', async (c) => {
	await requireSession(c); // your own check
	return relay(c.req.raw);
});
```

The viewer then takes `/api/dicom` as its DICOMweb root and sends the ticket you asked for with `createDicomClient().createTicket()` as the `X-Dicom-Ticket` header.

## What it does

- Reads `X-Dicom-Ticket` and calls `{baseUrl}/v1/dicomweb/{path}` with `Authorization: DicomTicket <ticket>`. A missing ticket is answered `401` (`ticket.missing`) without calling `dicom-server`.
- Forwards the ticket, `Accept-Encoding: identity`, `Accept` (so the transfer-syntax negotiation, HTJ2K included, is untouched) and `Range`. Never a cookie, `Authorization` or any other header of the browser.
- Streams the answer, never buffering it (frames, zips). It sends back only the representation headers (`Content-Type`, `Content-Length`, `Content-Range`, `Accept-Ranges`, `Content-Disposition`, `WWW-Authenticate`), never `Set-Cookie`, and marks the answer `private, no-store`.
- Passes `dicom-server`'s `401`, `403` and `404` (and its other statuses) unchanged, body included. A ticket `401` carries `WWW-Authenticate: DicomTicket`: treat it as "ask for a new ticket", not as an expired app session. An unreachable store is `502` (`dicomweb.upstream`), a slow one `504` (`dicomweb.timeout`, `timeoutMs`, default 30 s).
- **Links**: the gateway rewrites the `BulkDataURI` and `RetrieveURL` of WADO-RS metadata and QIDO-RS results to `/v1/dicomweb/...` (Orthanc's origin never leaves it); the relay rewrites that prefix to `mountPrefix`. The browser only ever sees the app's origin and can follow a `BulkDataURI` through the same route. This is the one place where a JSON answer is held in memory (metadata, at most 32 MiB).

## What it refuses

It is not an open proxy. The destination is the configured `baseUrl` plus `/v1/dicomweb/`; the path after `mountPrefix` is read segment by segment (letters, digits, `.`, `_`, `,`, `-` only: no dot segment, no encoded slash or backslash, no empty segment); only `GET` passes (`405` otherwise); a redirect from upstream is never followed. `dicom-server` still checks its own whitelist and the ticket's studies.

The relay never logs and no error holds the ticket. Keep the ticket out of your own access logs too: it travels in a header, never in a URL.

## Options

| Option | Meaning |
| --- | --- |
| `baseUrl` | the `dicom-server` origin, without `/v1` |
| `mountPrefix` | the absolute path the route is mounted at, for example `/api/dicom` |
| `fetch` | a `fetch` to use instead of the global one (tests) |
| `timeoutMs` | the longest wait for `dicom-server` to start answering (default 30 000) |
