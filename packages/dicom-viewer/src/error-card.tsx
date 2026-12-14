import { describe } from './errors';
import { AlertIcon } from './icons';
import type { ViewerError, ViewerMessages } from './types';

interface ErrorCardProps {
	error: ViewerError;
	messages: ViewerMessages;
	onRetry(): void;
}

export function ErrorCard({ error, messages, onRetry }: ErrorCardProps) {
	return (
		<div className="dv-error">
			<div className="dv-error-card" role="alert">
				<h3>
					<AlertIcon />
					{messages.unavailableTitle}
				</h3>
				<p>{describe(error, messages)}</p>
				{error.status ? (
					<small>
						{messages.details}: HTTP {error.status}
					</small>
				) : null}
				<button
					type="button"
					className="dv-btn dv-btn--filled"
					onClick={onRetry}
				>
					{messages.retry}
				</button>
			</div>
		</div>
	);
}
