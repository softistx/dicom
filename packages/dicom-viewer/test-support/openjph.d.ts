// biome-ignore-all lint/style/useNamingConvention: names of the third-party codec module

declare module '@cornerstonejs/codec-openjph/wasmjs' {
	interface FrameInfo {
		width: number;
		height: number;
		bitsPerSample: number;
		componentCount: number;
		isSigned: boolean;
		isUsingColorTransform: boolean;
	}
	interface Encoder {
		getDecodedBuffer(info: FrameInfo): Uint8Array;
		getEncodedBuffer(): Uint8Array;
		setDecompositions(levels: number): void;
		setQuality(lossless: boolean, quantizationStep: number): void;
		setProgressionOrder(order: number): void;
		encode(): void;
	}
	interface Module {
		HTJ2KEncoder: new () => Encoder;
	}
	export default function factory(options?: object): Promise<Module>;
}
