import type { Meta, StoryObj } from '@storybook/react-vite';
import { Suspense, useEffect, useState } from 'react';
import { DicomViewer, type KeyImage, type TicketGetter } from '../src';

const ROOT = '/dicomweb';
const CURRENT = '1.2.826.0.1.3680043.8.498.10001';

const getTicket: TicketGetter = async () => {
	const response = await fetch(`${ROOT}/__mock/ticket`);
	return ((await response.json()) as { ticket: string }).ticket;
};

const studies = [
	{ studyInstanceUid: CURRENT, label: 'Synthetic CT', current: true },
];

function Thumbnail({ keyImage }: { keyImage: KeyImage }) {
	const [url, setUrl] = useState<string>();
	useEffect(() => {
		const next = URL.createObjectURL(keyImage.image);
		setUrl(next);
		return () => URL.revokeObjectURL(next);
	}, [keyImage.image]);
	return (
		<figure style={{ margin: 0, display: 'grid', gap: '0.25rem' }}>
			{url ? (
				<img
					src={url}
					alt="Marked slice"
					data-testid="key-image"
					style={{ width: '6rem', borderRadius: '0.5rem' }}
				/>
			) : null}
			<figcaption
				data-testid="key-image-refs"
				title={`W ${keyImage.windowWidth} L ${keyImage.windowCenter}, ${keyImage.image.type}`}
				style={{ fontSize: '0.75rem' }}
			>
				frame {keyImage.frame}, W {keyImage.windowWidth} L{' '}
				{keyImage.windowCenter}, {keyImage.image.type}
			</figcaption>
		</figure>
	);
}

const meta = {
	title: 'Viewer/Key images',
	component: DicomViewer,
	parameters: { layout: 'fullscreen' },
	args: { dicomWebRoot: ROOT, getTicket, studies },
} satisfies Meta<typeof DicomViewer>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A host that receives key images and lists them, as a report would. */
export const HostReceivesKeyImages: Story = {
	tags: ['preview'],
	render: (args) => {
		const [received, setReceived] = useState<readonly KeyImage[]>([]);
		return (
			<div
				style={{
					minHeight: '100dvh',
					padding: '0.75rem',
					boxSizing: 'border-box',
					display: 'grid',
					gridTemplateRows: '46rem auto',
					gap: '0.5rem',
				}}
			>
				<div style={{ minHeight: 0, overflow: 'auto' }}>
					<Suspense fallback={<p>Loading the viewer</p>}>
						<DicomViewer
							{...args}
							onKeyImage={(keyImage) =>
								setReceived((now) => [...now, keyImage])
							}
						/>
					</Suspense>
				</div>
				<section
					aria-label="Key images"
					style={{
						display: 'flex',
						flexWrap: 'wrap',
						alignItems: 'start',
						gap: '0.75rem',
						padding: '0.75rem',
						minHeight: '2rem',
						border:
							'1px solid color-mix(in oklab, currentColor 15%, transparent)',
						borderRadius: '0.75rem',
					}}
				>
					<strong>Key images ({received.length})</strong>
					{received.map((keyImage, at) => (
						<Thumbnail
							key={`${keyImage.sopInstanceUid}-${at}`}
							keyImage={keyImage}
						/>
					))}
				</section>
			</div>
		);
	},
};

/** The patient-portal view: viewing tools and the host's download, nothing that edits. */
export const PortalReadOnly: Story = {
	render: (args) => {
		const [asked, setAsked] = useState<string>();
		return (
			<div
				style={{
					height: '100dvh',
					padding: '0.75rem',
					boxSizing: 'border-box',
				}}
			>
				<Suspense fallback={<p>Loading the viewer</p>}>
					<DicomViewer
						{...args}
						readOnly
						onKeyImage={() => {}}
						onRequestDownload={async (uid) => {
							setAsked(uid);
						}}
					/>
				</Suspense>
				<output data-testid="download-asked" hidden>
					{asked}
				</output>
			</div>
		);
	},
};
