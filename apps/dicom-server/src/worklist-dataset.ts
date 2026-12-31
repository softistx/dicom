import type { Element } from './dicom-file';
import { START, type WorklistRequest } from './worklist-request';

const PRIORITY = { routine: 'ROUTINE', urgent: 'HIGH', stat: 'STAT' } as const;

/** The DICOM dataset of a worklist answer for one entry. */
export function worklistDataset(request: WorklistRequest, studyUid: string) {
	const p = request.patient;
	const start = START.exec(request.scheduledStart);
	const [, y, mo, d, h, mi, s] = start ?? [];
	const el = (
		tag: readonly [number, number],
		vr: Element['vr'],
		value: string,
	): Element => ({ tag, vr, value });
	return [
		el([0x0008, 0x0005], 'CS', 'ISO_IR 192'),
		el([0x0008, 0x0050], 'SH', request.accessionNumber),
		el([0x0008, 0x0090], 'PN', ''),
		el([0x0010, 0x0010], 'PN', `${p.familyName}^${p.givenName}`),
		el([0x0010, 0x0020], 'LO', p.id),
		el([0x0010, 0x0021], 'LO', p.issuer),
		el([0x0010, 0x0030], 'DA', p.birthDate.replaceAll('-', '')),
		el([0x0010, 0x0040], 'CS', p.sex),
		el([0x0020, 0x000d], 'UI', studyUid),
		el([0x0032, 0x1032], 'PN', request.requestingPhysician),
		el([0x0032, 0x1060], 'LO', request.procedure.description),
		{
			tag: [0x0040, 0x0100] as const,
			items: [
				[
					el([0x0008, 0x0060], 'CS', request.modality),
					el([0x0040, 0x0001], 'AE', request.stationAeTitle ?? ''),
					el([0x0040, 0x0002], 'DA', `${y}${mo}${d}`),
					el([0x0040, 0x0003], 'TM', `${h}${mi}${s ?? '00'}`),
					el([0x0040, 0x0007], 'LO', request.procedure.description),
					{
						tag: [0x0040, 0x0008] as const,
						items: [
							[
								el([0x0008, 0x0100], 'SH', request.procedure.code),
								el([0x0008, 0x0102], 'SH', 'L'),
								el([0x0008, 0x0104], 'LO', request.procedure.description),
							],
						],
					},
					el([0x0040, 0x0009], 'SH', request.accessionNumber),
				],
			],
		},
		el([0x0040, 0x1001], 'SH', request.accessionNumber),
		el([0x0040, 0x1003], 'CS', PRIORITY[request.priority]),
	];
}
