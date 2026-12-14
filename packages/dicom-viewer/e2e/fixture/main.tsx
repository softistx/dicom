import { Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { DicomViewer } from '../../src/index';

createRoot(document.getElementById('root') as HTMLElement).render(
	<Suspense fallback={null}>
		<DicomViewer
			dicomWebRoot="/dicomweb"
			getTicket={async () => ({ ticket: 'x' })}
			studies={[{ studyInstanceUid: '1.2.3', current: true }]}
		/>
	</Suspense>,
);
