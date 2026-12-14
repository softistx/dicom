import { FileCard, ResponsiveGrid } from '@softistx/material/components';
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

function Thumbnail({ keyImage, at }: { keyImage: KeyImage; at: number }) {
	const [url, setUrl] = useState<string>();
	useEffect(() => {
		const next = URL.createObjectURL(keyImage.image);
		setUrl(next);
		return () => URL.revokeObjectURL(next);
	}, [keyImage.image]);
	return (
		<FileCard
			name={`Key image ${at + 1}`}
			data-testid="key-image-refs"
			data-refs={`frame ${keyImage.frame}, W ${keyImage.windowWidth} L ${keyImage.windowCenter}, ${keyImage.image.type}`}
			meta={`Frame ${keyImage.frame}`}
			icon={
				url ? (
					<img
						src={url}
						alt="Marked slice"
						data-testid="key-image"
						style={{
							width: '3rem',
							height: '3rem',
							objectFit: 'cover',
							borderRadius: '0.5rem',
						}}
					/>
				) : undefined
			}
		/>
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
					style={{ display: 'grid', gap: '0.5rem' }}
				>
					<strong>Key images ({received.length})</strong>
					{received.length > 0 ? (
						<ResponsiveGrid>
							{received.map((keyImage, at) => (
								<Thumbnail
									key={`${keyImage.sopInstanceUid}-${at}`}
									keyImage={keyImage}
									at={at}
								/>
							))}
						</ResponsiveGrid>
					) : null}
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
