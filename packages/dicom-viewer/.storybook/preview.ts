import { createElement } from 'react';
import './material.css';
import '@softistx/material/themes/lavande.css';
import '../src/styles.css';
import { NonceProvider } from '@softistx/material';
import { IconSpritesProvider } from '@softistx/material/components';
import type { Preview } from '@storybook/react-vite';

const preview: Preview = {
	parameters: { layout: 'fullscreen' },
	globalTypes: {
		mode: {
			description: 'Light or dark',
			toolbar: { items: ['light', 'dark'], dynamicTitle: true },
		},
	},
	initialGlobals: { mode: 'light' },
	decorators: [
		(Story, context) => {
			const dark = context.globals.mode === 'dark';
			const root = document.documentElement;
			root.dataset.nxgtTheme = 'lavande';
			root.dataset.theme = dark ? 'dark' : 'light';
			root.classList.toggle('dark', dark);
			document.body.style.background = 'var(--background)';
			// Select and ScrollArea inject a <style>; it carries the page's CSP nonce.
			return createElement(
				NonceProvider,
				null,
				createElement(
					IconSpritesProvider,
					{ base: '/assets/icons/sprites/', edition: 'free' },
					Story(),
				),
			);
		},
	],
};

export default preview;
