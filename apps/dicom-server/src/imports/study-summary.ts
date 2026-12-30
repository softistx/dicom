import type { ImportIssue, StudySummary } from './archive';
import type { InstanceInfo } from './instance-info';

/** A study while its instances are still being read. */
export interface StudyDraft {
	studyInstanceUid: string;
	dicomPatient: StudySummary['dicomPatient'];
	studyDate: string | null;
	modalities: Set<string>;
	description: string | null;
	instanceCount: number;
	patientIds: Set<string | null>;
}

/** Counts one instance into its study, starting the study on its first. */
export function tallyStudy(
	studies: Map<string, StudyDraft>,
	info: InstanceInfo,
): void {
	let study = studies.get(info.studyInstanceUid);
	if (!study) {
		study = {
			studyInstanceUid: info.studyInstanceUid,
			dicomPatient: info.patient,
			studyDate: info.studyDate,
			modalities: new Set(),
			description: info.description,
			instanceCount: 0,
			patientIds: new Set(),
		};
		studies.set(info.studyInstanceUid, study);
	}
	study.instanceCount += 1;
	study.patientIds.add(info.patient.id);
	if (info.modality) study.modalities.add(info.modality);
	study.studyDate ??= info.studyDate;
	study.description ??= info.description;
}

export function summarizeStudies(studies: ReadonlyMap<string, StudyDraft>): {
	studies: StudySummary[];
	errors: ImportIssue[];
} {
	const errors: ImportIssue[] = [];
	for (const study of studies.values()) {
		if (study.patientIds.size > 1)
			errors.push({
				code: 'import.patient-mismatch',
				message: 'The instances of this study name more than one patient id.',
				studyInstanceUid: study.studyInstanceUid,
			});
	}
	return {
		studies: [...studies.values()].map((study) => ({
			studyInstanceUid: study.studyInstanceUid,
			dicomPatient: study.dicomPatient,
			studyDate: study.studyDate,
			modalities: [...study.modalities].sort(),
			description: study.description,
			instanceCount: study.instanceCount,
		})),
		errors,
	};
}
