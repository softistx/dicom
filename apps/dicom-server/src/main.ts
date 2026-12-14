import { clavix } from '@softistx/alxia-clavix';
import { connectInBackground } from '@softistx/redis';
import {
	createLogger,
	createTelemetry,
	jsonLinesExporter,
} from '@softistx/telemetry';
import { RedisClient } from 'bun';
import { createApp } from './app';
import { acceptedIssuer } from './auth';
import { ConfigError, loadConfig } from './config';
import { bindDoseReportQueue } from './events/dose-queue';
import { createDoseReports, redisDoseState } from './events/dose-reports';
import { createFollower } from './events/follower';
import { createOrganizationResolver } from './events/organization';
import { bindStudyReceivedQueue } from './events/queue';
import { redisEventsState } from './events/state';
import { createStudyEvents } from './events/study-events';
import { createImportService } from './imports/service';
import {
	redisImportLocker,
	redisImportStore,
	s3Quarantine,
} from './imports/store';
import { createMetrics } from './metrics';
import { createObjects } from './objects';
import { createOrthancClient } from './orthanc';
import { createTicketService, redisTicketStore } from './tickets/tickets';
import { createWorklistStore } from './worklist';

/** The DICOMweb gateway in front of Orthanc (slice 2: its foundation; the routes come with the next slices). */

let config: ReturnType<typeof loadConfig>;
try {
	config = loadConfig();
} catch (error) {
	if (error instanceof ConfigError) {
		console.error(`dicom-server: ${error.message}`);
		process.exit(78);
	}
	throw error;
}

const telemetry = createTelemetry('dicom-server', {
	environment: config.environment,
	exporters: [jsonLinesExporter()],
}).install();
const log = createLogger('dicom-server');

const orthanc = createOrthancClient({
	url: config.orthanc.url,
	user: config.orthanc.user,
	password: config.orthanc.password,
	timeoutMs: config.orthanc.timeoutMs,
});

// Redis may be down at start: the client retries in the background and
// /health reports it, instead of the process dying with it.
const redis = new RedisClient(config.redisUrl, { enableOfflineQueue: false });
const redisBackground = connectInBackground(redis, {
	onDown: (error) => log.warn('redis unavailable', error),
	onUp: () => log.info('redis is back'),
});

const objects = createObjects({
	bucket: config.s3.bucket,
	endpoint: config.s3.endpoint,
	region: config.s3.region,
	accessKeyId: config.s3.accessKeyId,
	secretAccessKey: config.s3.secretAccessKey,
});

// Machine tokens only (client credentials). Sender-constrained (DPoP) tokens are
// refused until the consuming app asks for them: no `dpop` option is given.
const verifier = clavix({
	issuers: acceptedIssuer(config.clavix.issuer),
	audience: config.clavix.audience,
});

const eventsState = redisEventsState(redis);
const events = createStudyEvents({
	queue: bindStudyReceivedQueue(redis),
	state: eventsState,
});

const imports = createImportService({
	store: redisImportStore(redis),
	locker: redisImportLocker(redis),
	quarantine: s3Quarantine(objects),
	orthanc,
	events,
	settings: config.imports,
	now: Date.now,
	live: new Map(),
});

const app = createApp({
	imports,
	verifier,
	metrics: createMetrics(),
	tickets: createTicketService({ store: redisTicketStore(redis) }),
	dicomweb: { orthanc, timeoutMs: 120_000 },
	healthTimeoutMs: config.healthTimeoutMs,
	worklist: createWorklistStore({
		directory: config.worklist.directory,
		uidRoot: config.worklist.uidRoot,
	}),
	checks: {
		orthanc: () => orthanc.ping({ timeoutMs: config.healthTimeoutMs }),
		redis: async () => {
			await redis.ping();
		},
		s3: async () => {
			await objects.list({ limit: 1, timeoutMs: config.healthTimeoutMs });
		},
	},
});

// "Images received" events: follows Orthanc's change feed from its saved position.
const studyEvents = createFollower({
	orthanc,
	state: eventsState,
	events,
	doseReports: createDoseReports({
		orthanc,
		queue: bindDoseReportQueue(redis),
		state: redisDoseState(redis),
	}),
	organizations: createOrganizationResolver({
		worklistDirectory: config.worklist.directory,
		aeOrganizations: config.aeOrganizations,
	}),
	pollMs: config.eventsPollMs,
});
studyEvents.start();

// The 24 h purge of imports never committed, and the sweep of what a crash left.
const sweepImports = () =>
	imports.sweep().catch((error) => log.warn('import sweep failed', error));
const importSweeper = setInterval(sweepImports, config.imports.sweepMs);
void sweepImports();

app
	.onStop(async () => {
		clearInterval(importSweeper);
		await studyEvents.stop();
		redisBackground.stop();
		redis.close();
		await telemetry.close();
	})
	// The import upload is streamed to disk under its own cap, so the server's body limit is that cap.
	.listen({
		port: config.port,
		maxRequestBodySize: config.imports.maxBytes + 64 * 1024,
	});

log.info('dicom-server listening', { port: config.port });
