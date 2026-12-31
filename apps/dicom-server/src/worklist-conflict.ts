export class WorklistConflictError extends Error {
	readonly code: 'worklist.conflict' | 'worklist.study-conflict';
	constructor(
		reason: string,
		code: 'worklist.conflict' | 'worklist.study-conflict' = 'worklist.conflict',
	) {
		super(reason);
		this.name = 'WorklistConflictError';
		this.code = code;
	}
}
