/** Frames a second while a stack plays. */
export const CINE_FPS = 10;

export interface Cine {
	readonly playing: boolean;
	play(): void;
	stop(): void;
	toggle(): void;
}

/** A looping player: `step` advances one image (and wraps), `changed` tells the state moved. */
export function createCine(step: () => void, changed: () => void): Cine {
	let timer: ReturnType<typeof setInterval> | null = null;
	const cine: Cine = {
		get playing() {
			return timer !== null;
		},
		play() {
			if (timer !== null) return;
			timer = setInterval(step, 1000 / CINE_FPS);
			changed();
		},
		stop() {
			if (timer === null) return;
			clearInterval(timer);
			timer = null;
			changed();
		},
		toggle() {
			if (timer === null) cine.play();
			else cine.stop();
		},
	};
	return cine;
}
