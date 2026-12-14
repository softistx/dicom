import type { StorybookConfig } from '@storybook/react-vite';
import tailwindcss from '@tailwindcss/vite';

const config: StorybookConfig = {
	stories: ['../stories/**/*.stories.tsx'],
	framework: '@storybook/react-vite',
	addons: [],
	// The host serves the Font Awesome Free sprites (solid, regular, brands) the Icon draws from.
	staticDirs: [
		{
			from: '../node_modules/@fortawesome/fontawesome-free/sprites',
			to: '/assets/icons/sprites',
		},
	],
	core: { disableTelemetry: true },
	// These tools inject <style> elements without a nonce, which the strict CSP of the
	// checks refuses; the story needs none of them.
	features: {
		backgrounds: false,
		outline: false,
		measure: false,
		highlight: false,
	},
	viteFinal: async (viteConfig) => ({
		...viteConfig,
		// @softistx/material's stylesheet is Tailwind 4 source.
		plugins: [...(viteConfig.plugins ?? []), tailwindcss()],
		// The decoder workers are modules, as the loader creates them.
		resolve: {
			...viteConfig.resolve,
			// vtk.js's XML writer extends Node's EventEmitter; a browser build needs the npm
			// `events` package in its place (a consuming app's bundler needs the same alias).
			alias: {
				...(viteConfig.resolve?.alias as Record<string, string>),
				events: 'events/events.js',
			},
		},
		worker: { ...viteConfig.worker, format: 'es' },
		optimizeDeps: {
			...viteConfig.optimizeDeps,
			// The codecs and the loader's worker use `new URL(..., import.meta.url)`, which
			// the dependency optimizer would rewrite away from their files.
			exclude: [
				...(viteConfig.optimizeDeps?.exclude ?? []),
				'@cornerstonejs/dicom-image-loader',
				'@cornerstonejs/codec-openjph',
				'@cornerstonejs/codec-charls',
				'@cornerstonejs/codec-libjpeg-turbo-8bit',
				'@cornerstonejs/codec-openjpeg',
			],
		},
	}),
};

export default config;
