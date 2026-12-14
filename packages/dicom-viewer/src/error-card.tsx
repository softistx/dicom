import { Button } from '@softistx/material/components';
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
				<Button onClick={onRetry}>{messages.retry}</Button>
			</div>
		</div>
	);
}
