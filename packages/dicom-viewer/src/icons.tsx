import type { ReactElement, SVGProps } from 'react';

/** Icons drawn for this package (24 px grid, 1.8 stroke). No third-party icon set is used. */
function Icon(
	props: SVGProps<SVGSVGElement> & { children: ReactElement | ReactElement[] },
) {
	const { children, ...rest } = props;
	return (
		<svg
			viewBox="0 0 24 24"
			width="1em"
			height="1em"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.8"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			focusable="false"
			{...rest}
		>
			{children}
		</svg>
	);
}

export const ScrollIcon = () => (
	<Icon>
		<path d="M12 4v16" />
		<path d="m8 8 4-4 4 4" />
		<path d="m8 16 4 4 4-4" />
	</Icon>
);

export const StarIcon = ({ filled }: { filled?: boolean }) => (
	<Icon fill={filled ? 'currentColor' : 'none'}>
		<path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8-4.3-4.1 5.9-.9z" />
	</Icon>
);

export const LayersIcon = () => (
	<Icon>
		<path d="m12 4 8 4-8 4-8-4z" />
		<path d="m4 12 8 4 8-4" />
		<path d="m4 16 8 4 8-4" />
	</Icon>
);

export const ClockIcon = () => (
	<Icon>
		<circle cx="12" cy="12" r="8" />
		<path d="M12 8v4l3 2" />
	</Icon>
);

export const AlertIcon = () => (
	<Icon>
		<path d="M12 4 3.5 19h17z" />
		<path d="M12 10v4" />
		<path d="M12 17h.01" />
	</Icon>
);

export const ResetIcon = () => (
	<Icon>
		<path d="M4 12a8 8 0 1 0 3-6.2" />
		<path d="M4 4v4h4" />
	</Icon>
);

export const ChevronUpIcon = () => (
	<Icon>
		<path d="m6 15 6-6 6 6" />
	</Icon>
);

export const ChevronDownIcon = () => (
	<Icon>
		<path d="m6 9 6 6 6-6" />
	</Icon>
);
