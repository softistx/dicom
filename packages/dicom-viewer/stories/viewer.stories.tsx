import type { Meta, StoryObj } from '@storybook/react-vite';
import { Suspense } from 'react';
import { DicomViewer, type TicketGetter } from '../src';

const ROOT = '/dicomweb';
const CURRENT = '1.2.826.0.1.3680043.8.498.10001';
const PRIOR = '1.2.826.0.1.3680043.8.498.10002';

/**
 * The relay of the story issues tickets from `/dicomweb/__mock/ticket`: the first one
 * expires before the frames, so the viewer has to ask for a second one on the 401.
 */
const getTicket: TicketGetter = async () => {
	const response = await fetch(`${ROOT}/__mock/ticket`);
	const body = (await response.json()) as { ticket: string };
	return body.ticket;
};

const studies = [
	{ studyInstanceUid: CURRENT, label: 'Synthetic CT, current', current: true },
	{ studyInstanceUid: PRIOR, label: 'Synthetic CT, prior' },
];

const meta = {
	title: 'Viewer/DicomViewer',
	component: DicomViewer,
	parameters: { layout: 'fullscreen' },
	render: (args) => (
		<div
			style={{ height: '100dvh', padding: '0.75rem', boxSizing: 'border-box' }}
		>
			<Suspense fallback={<p>Loading the viewer</p>}>
				<DicomViewer {...args} />
			</Suspense>
		</div>
	),
	args: {
		dicomWebRoot: ROOT,
		getTicket,
		studies,
		onKeyImage: () => {},
		// The e2e reads what the host receives.
		onMeasurementsChange: (measurements) => {
			Object.assign(window, { measurementsSeen: measurements });
		},
	},
} satisfies Meta<typeof DicomViewer>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A synthetic 24-slice study, HTJ2K, with one prior; the first ticket expires on the frames. */
export const Default: Story = {
	tags: ['preview'],
	args: {
		header: (
			<div style={{ padding: '0.75rem 1rem' }}>
				<strong>Synthetic phantom</strong> <span>Test data, no patient</span>
			</div>
		),
	},
};

/** Viewing tools only: no key image, no measures. */
export const ReadOnly: Story = { args: { readOnly: true } };

/** Viewing tools, with the MPR and compare modes a host may switch on. */
export const ReadOnlyWithModes: Story = {
	args: { readOnly: true, mpr: true, compare: true },
};
