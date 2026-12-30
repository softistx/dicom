/** Streams a body through, counting its bytes; `finish` runs once, whichever way it ends. */
export function metered(
	body: ReadableStream<Uint8Array>,
	finish: (bytes: number, outcome: 'complete' | 'aborted' | 'error') => void,
): ReadableStream<Uint8Array> {
	const reader = body.getReader();
	let bytes = 0;
	let ended = false;
	const end = (outcome: 'complete' | 'aborted' | 'error') => {
		if (ended) return;
		ended = true;
		finish(bytes, outcome);
	};
	return new ReadableStream<Uint8Array>(
		{
			async pull(controller) {
				try {
					const { done, value } = await reader.read();
					if (done) {
						controller.close();
						end('complete');
						return;
					}
					bytes += value.byteLength;
					controller.enqueue(value);
				} catch (error) {
					end('error');
					controller.error(error);
				}
			},
			async cancel(reason) {
				end('aborted');
				await reader.cancel(reason).catch(() => undefined);
			},
		},
		{ highWaterMark: 0 },
	);
}
