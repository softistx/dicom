/** A window preset: the width and centre of the grey scale, in the series' units (HU for CT). */
export interface WindowPreset {
	id: 'lung' | 'bone' | 'brain' | 'softTissue' | 'mediastinum' | 'abdomen';
	width: number;
	center: number;
}

/** The CT presets of the reading room (Hounsfield units). */
export const CT_PRESETS: readonly WindowPreset[] = [
	{ id: 'lung', width: 1500, center: -600 },
	{ id: 'bone', width: 1800, center: 400 },
	{ id: 'brain', width: 80, center: 40 },
	{ id: 'softTissue', width: 400, center: 40 },
	{ id: 'mediastinum', width: 350, center: 50 },
	{ id: 'abdomen', width: 400, center: 60 },
];

/** Presets only make sense where the values are Hounsfield units. */
export function presetsFor(
	modality: string | undefined,
): readonly WindowPreset[] {
	return modality === 'CT' ? CT_PRESETS : [];
}

/** The preset the window equals (within a unit of rounding), or null for a custom window. */
export function matchPreset(
	window: { width: number; center: number } | null,
	presets: readonly WindowPreset[] = CT_PRESETS,
): WindowPreset['id'] | null {
	if (!window) return null;
	const found = presets.find(
		(preset) =>
			Math.abs(preset.width - window.width) <= 1 &&
			Math.abs(preset.center - window.center) <= 1,
	);
	return found?.id ?? null;
}
