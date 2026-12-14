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

export const WindowIcon = () => (
	<Icon>
		<circle cx="12" cy="12" r="8" />
		<path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" />
	</Icon>
);

export const ZoomIcon = () => (
	<Icon>
		<circle cx="11" cy="11" r="6" />
		<path d="m20 20-4.2-4.2" />
		<path d="M11 8.5v5" />
		<path d="M8.5 11h5" />
	</Icon>
);

export const PanIcon = () => (
	<Icon>
		<path d="M12 3v18" />
		<path d="M3 12h18" />
		<path d="m9 6 3-3 3 3" />
		<path d="m9 18 3 3 3-3" />
		<path d="m6 9-3 3 3 3" />
		<path d="m18 9 3 3-3 3" />
	</Icon>
);

export const LengthIcon = () => (
	<Icon>
		<path d="m4 16 12-12 4 4L8 20z" />
		<path d="m8 12 2 2" />
		<path d="m11 9 2 2" />
		<path d="m14 6 1.5 1.5" />
	</Icon>
);

export const AngleIcon = () => (
	<Icon>
		<path d="M4 19 17 5" />
		<path d="M4 19h16" />
		<path d="M10 19a6 6 0 0 0-1.6-4" />
	</Icon>
);

export const RoiIcon = () => (
	<Icon>
		<ellipse cx="12" cy="12" rx="8" ry="5.5" strokeDasharray="3 2.6" />
	</Icon>
);

export const InvertIcon = () => (
	<Icon>
		<rect x="4" y="4" width="16" height="16" rx="3" />
		<path d="M12 4v16" />
		<path d="M12 4h5a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3h-5z" fill="currentColor" />
	</Icon>
);

export const PlayIcon = () => (
	<Icon>
		<path d="M8 5.5v13l10-6.5z" fill="currentColor" />
	</Icon>
);

export const PauseIcon = () => (
	<Icon>
		<path d="M8 5.5v13" strokeWidth="3.2" />
		<path d="M16 5.5v13" strokeWidth="3.2" />
	</Icon>
);

export const TrashIcon = () => (
	<Icon>
		<path d="M5 7h14" />
		<path d="M10 7V4.5h4V7" />
		<path d="m7 7 1 12.5h8L17 7" />
	</Icon>
);

export const MprIcon = () => (
	<Icon>
		<rect x="3.5" y="3.5" width="17" height="17" rx="2" />
		<path d="M12 3.5v17" />
		<path d="M12 12h8.5" />
	</Icon>
);

export const CompareIcon = () => (
	<Icon>
		<rect x="3.5" y="4.5" width="7.5" height="15" rx="1.5" />
		<rect x="13" y="4.5" width="7.5" height="15" rx="1.5" />
	</Icon>
);

export const ChevronIcon = () => (
	<Icon>
		<path d="m6 9 6 6 6-6" />
	</Icon>
);

export const LinkIcon = () => (
	<Icon>
		<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" />
		<path d="M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1-1" />
	</Icon>
);

export const RulerIcon = () => (
	<Icon>
		<path d="m4 16 12-12 4 4L8 20z" />
		<path d="m8 12 2 2m1-5 2 2" />
	</Icon>
);

export const DownloadIcon = () => (
	<Icon>
		<path d="M12 4v11" />
		<path d="m7 11 5 5 5-5" />
		<path d="M5 20h14" />
	</Icon>
);

export const MoreIcon = () => (
	<Icon>
		<circle cx="5" cy="12" r="1.2" />
		<circle cx="12" cy="12" r="1.2" />
		<circle cx="19" cy="12" r="1.2" />
	</Icon>
);
