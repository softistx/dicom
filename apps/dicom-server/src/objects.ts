import { bindBucket, defineBucket } from '@softistx/s3';

export interface ObjectStoreConfig {
	readonly bucket: string;
	readonly endpoint: string;
	readonly region: string;
	readonly accessKeyId: string;
	readonly secretAccessKey: string;
}

/** The private bucket (quarantine for imports; the health check lists it). */
export const createObjects = (config: ObjectStoreConfig) =>
	bindBucket(
		defineBucket<string>({ bucket: config.bucket, key: (key) => key }),
		{
			endpoint: config.endpoint,
			region: config.region,
			accessKeyId: config.accessKeyId,
			secretAccessKey: config.secretAccessKey,
		},
	);
