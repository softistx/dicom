import { bindBucket, defineBucket } from '@softistx/s3';
import type { ObjectStore } from './store';

/** An in-memory object store for specs. */
export function memoryObjects(): ObjectStore & {
	readonly objects: Map<string, Uint8Array>;
} {
	const objects = new Map<string, Uint8Array>();
	return {
		objects,
		async put(key, body) {
			objects.set(
				key,
				typeof body === 'string' ? new TextEncoder().encode(body) : body,
			);
		},
		async bytes(key) {
			return objects.get(key);
		},
		async exists(key) {
			return objects.has(key);
		},
	};
}

/** A real S3 bucket (the e2e's MinIO) through the same client main.ts binds. */
export function s3Objects(options: {
	bucket: string;
	endpoint: string;
	region: string;
	accessKeyId: string;
	secretAccessKey: string;
}) {
	const { bucket, ...credentials } = options;
	return bindBucket(
		defineBucket<string>({ bucket, key: (key) => key }),
		credentials,
	);
}
