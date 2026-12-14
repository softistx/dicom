# Events: images received and dose reports

`dicom-server` announces what it stored on Redis queues, through `@softistx/redis`. Your app consumes them with typed helpers; it never polls Orthanc.

## Images received

```ts
import { consumeStudyReceived } from '@softistx/dicom';

// `queue` is your @softistx/redis binding of the `dicom-study-received` queue.
consumeStudyReceived(queue, async (event) => {
	await markImagesAvailable(event);
});
```

Payload: `{ eventId, organizationId | null, studyInstanceUid, accessionNumber | null, update, source: 'modality' | 'import', importId | null, dicomPatient: { id, name, birthDate, sex }, modalities, studyDate, description, seriesCount, instanceCount, receivedAt }`.

An `import` event whose study UID collided with another patient's study carries the new, remapped `studyInstanceUid`; the import's status gives the original one.

- **When.** Once a study has been quiet for `STUDY_QUIET_SECONDS` (default 60; the compose file passes it to Orthanc's stable age). Instances that arrive later give a new event with `update: true`.
- **Which organisation.** From the worklist entry matched by accession number, else from the sending AE title in `AE_ORGANIZATIONS`, else `null`. An event with `null` cannot be attributed: add the AE title to the mapping ([deploy guide](./deploy.md)).
- **At least once.** Deduplicate on `eventId` (a hash of the study and its content), so a replay after a restart is a no-op. The follower keeps its position and each study's last emission in Redis; markers expire after `EVENTS_RETENTION_DAYS` (default 90).
- **Strict.** A payload that does not match throws in the consumer, so the job is retried and then fails visibly. `isStudyReceivedEvent()` is the check.
- **A queue name** has no colon (`@softistx/redis` forbids it): `dicom-study-received`, exported as `STUDY_RECEIVED_QUEUE`.

## Dose reports

```ts
import { consumeDoseReport } from '@softistx/dicom';

consumeDoseReport(queue, async (event) => {
	// { eventId, studyInstanceUid, accessionNumber, organizationId | null, modality,
	//   ctdiVolMaxMGy, dlpTotalMGyCm, dapTotalGyCm2, fluoroscopyTimeSeconds,
	//   irradiationEvents: [{ uid, acquisitionType, ctdiVolMGy, dlpMGyCm, dapGyCm2 }],
	//   deviceSerial, reportedAt }
	await saveDose(event);
});
```

- One event per study that holds a Radiation Dose Structured Report, sent after the study's own "images received" event, on the queue `dicom-dose-report` (`DOSE_REPORT_QUEUE`).
- **No report, no event.** Treat the absence as "no dose data".
- Units are fixed by the names (mGy, mGy.cm, Gy.cm2, seconds); a value the report does not carry, or carries in a unit that cannot be converted, is `null`. The number of exposures is `irradiationEvents.length`.
- `eventId` is stable for one report, so a re-read is a no-op; a replaced or added report gives a new event for the same study.

## Delivery in practice

Both queues are at least once with retries. Make the handler idempotent, keep it short, and move heavy work to your own queue. If your consumer is down, events wait in Redis (capped at 96 MB with no eviction: a full Redis refuses new events rather than dropping old ones, see the [deploy guide](./deploy.md)).
