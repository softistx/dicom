import { EntityHeader } from '@softistx/material/components';
import { useIsMobile } from '@softistx/material/hooks';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Suspense } from 'react';
import { DicomViewer, type TicketGetter } from '../src';

const ROOT = '/dicomweb';
const CURRENT = '1.2.826.0.1.3680043.8.498.10001';
const PRIOR = '1.2.826.0.1.3680043.8.498.10002';

/** The host's identity row: a card on a desktop, one line on a phone so the image starts first. */
function Identity() {
	const phone = useIsMobile();
	if (phone)
		return (
			<p
				style={{
					margin: 0,
					overflow: 'hidden',
					textOverflow: 'ellipsis',
					whiteSpace: 'nowrap',
					fontSize: '0.875rem',
				}}
			>
				<strong>Synthetic phantom</strong> · CT, 24 slices
			</p>
		);
	return (
		<EntityHeader
			headingLevel={2}
			title="Synthetic phantom"
			avatar={{ name: 'Synthetic phantom' }}
			metadata={[
				{ label: 'Exam', value: 'CT, 24 slices' },
				{ label: 'Source', value: 'Test data, no patient' },
			]}
		/>
	);
}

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
		header: <Identity />,
	},
};

/** Viewing tools only: no key image, no measures. */
export const ReadOnly: Story = { args: { readOnly: true } };

/** Viewing tools, with the MPR and compare modes a host may switch on. */
export const ReadOnlyWithModes: Story = {
	args: { readOnly: true, mpr: true, compare: true },
};

/** The series list is still loading: the panel shows placeholders, the screen a progress line. */
export const Loading: Story = {
	args: { dicomWebRoot: '/dicomweb-slow' },
};

/** The relay answers 500: an error state with a Retry on the screen. */
export const FailedFetch: Story = {
	args: { dicomWebRoot: '/dicomweb-fail' },
};

/** A study with no viewable series: an empty state, not a blank screen. */
export const EmptyStudy: Story = {
	args: { dicomWebRoot: '/dicomweb-empty' },
};

/** The frame drawn dark inside a light host, as a reading room. */
export const DarkChrome: Story = {
	args: { chrome: 'dark' },
};
