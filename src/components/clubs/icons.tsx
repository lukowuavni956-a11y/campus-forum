// src/components/clubs/icons.tsx
import type { SVGProps } from 'react';

type IconProps = SVGProps<SVGSVGElement> & {
  filled?: boolean;
};

function baseProps(props: IconProps): SVGProps<SVGSVGElement> {
  const { filled: _filled, className = 'h-4 w-4 shrink-0', ...rest } = props;
  return {
    xmlns: 'http://www.w3.org/2000/svg',
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.75,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
    className,
    ...rest
  };
}

export function ClubIconSpark(props: IconProps): JSX.Element {
  return (
    <svg {...baseProps(props)}>
      <path d='M12 3l1.9 5.4L19.3 10l-5.4 1.9L12 17.3l-1.9-5.4L4.7 10l5.4-1.6L12 3z' />
      <path d='M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16z' />
    </svg>
  );
}

export function ClubIconShieldCheck(props: IconProps): JSX.Element {
  return (
    <svg {...baseProps(props)}>
      <path d='M12 3l7.5 3v5.4c0 4.8-3.2 8.7-7.5 9.6-4.3-.9-7.5-4.8-7.5-9.6V6L12 3z' />
      <path d='M9.2 12.2l2 2 3.8-4' />
    </svg>
  );
}

export function ClubIconUsers(props: IconProps): JSX.Element {
  return (
    <svg {...baseProps(props)}>
      <path d='M16 20v-1.5a3.5 3.5 0 00-3.5-3.5h-5A3.5 3.5 0 004 18.5V20' />
      <circle cx='10' cy='8.5' r='3.25' />
      <path d='M20 20v-1.3a3.2 3.2 0 00-2.4-3.1' />
      <path d='M15.2 5.4a3.25 3.25 0 010 6.2' />
    </svg>
  );
}

export function ClubIconSearch(props: IconProps): JSX.Element {
  return (
    <svg {...baseProps(props)}>
      <circle cx='11' cy='11' r='6.5' />
      <path d='M16 16l4.2 4.2' />
    </svg>
  );
}

export function ClubIconKey(props: IconProps): JSX.Element {
  return (
    <svg {...baseProps(props)}>
      <circle cx='8' cy='15' r='4' />
      <path d='M10.9 12.1L20 3' />
      <path d='M16 7l2.5 2.5' />
      <path d='M18.5 4.5L21 7' />
    </svg>
  );
}

export function ClubIconPlus(props: IconProps): JSX.Element {
  return (
    <svg {...baseProps(props)}>
      <path d='M12 5v14' />
      <path d='M5 12h14' />
    </svg>
  );
}

export function ClubIconCheck(props: IconProps): JSX.Element {
  return (
    <svg {...baseProps(props)}>
      <path d='M5 12.5l4.5 4.5L19 7.5' />
    </svg>
  );
}

export function ClubIconX(props: IconProps): JSX.Element {
  return (
    <svg {...baseProps(props)}>
      <path d='M6 6l12 12' />
      <path d='M18 6L6 18' />
    </svg>
  );
}

export function ClubIconChevronRight(props: IconProps): JSX.Element {
  return (
    <svg {...baseProps(props)}>
      <path d='M9 6l6 6-6 6' />
    </svg>
  );
}

export function ClubIconChevronLeft(props: IconProps): JSX.Element {
  return (
    <svg {...baseProps(props)}>
      <path d='M15 6l-6 6 6 6' />
    </svg>
  );
}

export function ClubIconChevronDown(props: IconProps): JSX.Element {
  return (
    <svg {...baseProps(props)}>
      <path d='M6 9l6 6 6-6' />
    </svg>
  );
}

export function ClubIconArrowLeft(props: IconProps): JSX.Element {
  return (
    <svg {...baseProps(props)}>
      <path d='M19 12H5' />
      <path d='M11 6l-6 6 6 6' />
    </svg>
  );
}

export function ClubIconSettings(props: IconProps): JSX.Element {
  return (
    <svg {...baseProps(props)}>
      <circle cx='12' cy='12' r='3' />
      <path d='M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 11-4 0v-.09a1.65 1.65 0 00-1-1.51 1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 110-4h.09a1.65 1.65 0 001.51-1 1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06a1.65 1.65 0 001.82.33h.08a1.65 1.65 0 001-1.51V3a2 2 0 114 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82v.08a1.65 1.65 0 001.51 1H21a2 2 0 110 4h-.09a1.65 1.65 0 00-1.51 1z' />
    </svg>
  );
}

export function ClubIconCalendar(props: IconProps): JSX.Element {
  return (
    <svg {...baseProps(props)}>
      <rect x='3.5' y='5' width='17' height='15.5' rx='2.5' />
      <path d='M8 3.5v3' />
      <path d='M16 3.5v3' />
      <path d='M3.5 9.5h17' />
    </svg>
  );
}

export function ClubIconMapPin(props: IconProps): JSX.Element {
  return (
    <svg {...baseProps(props)}>
      <path d='M12 21s-6.5-5.4-6.5-10.5a6.5 6.5 0 1113 0C18.5 15.6 12 21 12 21z' />
      <circle cx='12' cy='10.5' r='2.25' />
    </svg>
  );
}

export function ClubIconClock(props: IconProps): JSX.Element {
  return (
    <svg {...baseProps(props)}>
      <circle cx='12' cy='12' r='8.5' />
      <path d='M12 7.5V12l3 2' />
    </svg>
  );
}

export function ClubIconHeart(props: IconProps): JSX.Element {
  const { filled } = props;
  return (
    <svg
      {...baseProps(props)}
      fill={filled ? 'currentColor' : 'none'}
    >
      <path d='M12 20.2s-7.5-4.6-7.5-10.1A4.3 4.3 0 018.8 5.8c1.4 0 2.6.7 3.2 1.7.6-1 1.8-1.7 3.2-1.7a4.3 4.3 0 014.3 4.3c0 5.5-7.5 10.1-7.5 10.1z' />
    </svg>
  );
}

export function ClubIconComment(props: IconProps): JSX.Element {
  return (
    <svg {...baseProps(props)}>
      <path d='M20 11.5a7.5 7.5 0 01-7.5 7.5c-1.3 0-2.5-.3-3.6-.9L4 19.5l1.4-4.2A7.4 7.4 0 014.5 11.5 7.5 7.5 0 0112 4h.5A7.5 7.5 0 0120 11.5z' />
    </svg>
  );
}

export function ClubIconPin(props: IconProps): JSX.Element {
  return (
    <svg {...baseProps(props)}>
      <path d='M9 4h6l-1 6 3 3v1.5H7V13l3-3-1-6z' />
      <path d='M12 14.5V20' />
    </svg>
  );
}

export function ClubIconTrash(props: IconProps): JSX.Element {
  return (
    <svg {...baseProps(props)}>
      <path d='M4.5 7h15' />
      <path d='M9.5 7V4.8c0-.5.4-.8.9-.8h3.2c.5 0 .9.3.9.8V7' />
      <path d='M6.8 7l.8 12.2c.1.9.8 1.6 1.7 1.6h5.4c.9 0 1.6-.7 1.7-1.6L17.2 7' />
    </svg>
  );
}

export function ClubIconUpload(props: IconProps): JSX.Element {
  return (
    <svg {...baseProps(props)}>
      <path d='M12 15V4.5' />
      <path d='M7.5 9L12 4.5 16.5 9' />
      <path d='M4.5 15.5v2.5a2 2 0 002 2h11a2 2 0 002-2v-2.5' />
    </svg>
  );
}

export function ClubIconPhoto(props: IconProps): JSX.Element {
  return (
    <svg {...baseProps(props)}>
      <rect x='3.5' y='4.5' width='17' height='15' rx='2.5' />
      <circle cx='9' cy='9.5' r='1.5' />
      <path d='M20.5 15.5l-4.5-4.5L7 19.5' />
    </svg>
  );
}

export function ClubIconBell(props: IconProps): JSX.Element {
  return (
    <svg {...baseProps(props)}>
      <path d='M6.5 9.5a5.5 5.5 0 0111 0c0 5 2 6.5 2 6.5h-15s2-1.5 2-6.5' />
      <path d='M10 19a2.2 2.2 0 004 0' />
    </svg>
  );
}

export function ClubIconLock(props: IconProps): JSX.Element {
  return (
    <svg {...baseProps(props)}>
      <rect x='5' y='11' width='14' height='9.5' rx='2' />
      <path d='M8 11V7.5a4 4 0 018 0V11' />
    </svg>
  );
}

export function ClubIconGlobe(props: IconProps): JSX.Element {
  return (
    <svg {...baseProps(props)}>
      <circle cx='12' cy='12' r='8.5' />
      <path d='M3.8 12h16.4' />
      <path d='M12 3.5a13 13 0 013.4 8.5A13 13 0 0112 20.5a13 13 0 01-3.4-8.5A13 13 0 0112 3.5z' />
    </svg>
  );
}

export function ClubIconCopy(props: IconProps): JSX.Element {
  return (
    <svg {...baseProps(props)}>
      <rect x='9' y='9' width='10.5' height='10.5' rx='2' />
      <path d='M6 15H5.5a2 2 0 01-2-2V5.5a2 2 0 012-2H13a2 2 0 012 2V6' />
    </svg>
  );
}

export function ClubIconRefresh(props: IconProps): JSX.Element {
  return (
    <svg {...baseProps(props)}>
      <path d='M20 11a8 8 0 00-14.5-4.5L4 8' />
      <path d='M4 4v4h4' />
      <path d='M4 13a8 8 0 0014.5 4.5L20 16' />
      <path d='M20 20v-4h-4' />
    </svg>
  );
}

export function ClubIconSwitchHorizontal(props: IconProps): JSX.Element {
  return (
    <svg {...baseProps(props)}>
      <path d='M17 4l3 3-3 3' />
      <path d='M4 7h16' />
      <path d='M7 20l-3-3 3-3' />
      <path d='M20 17H4' />
    </svg>
  );
}

export function ClubIconSliders(props: IconProps): JSX.Element {
  return (
    <svg {...baseProps(props)}>
      <path d='M4 7h9' />
      <path d='M17 7h3' />
      <circle cx='15' cy='7' r='2' />
      <path d='M4 17h3' />
      <path d='M11 17h9' />
      <circle cx='9' cy='17' r='2' />
    </svg>
  );
}

export function ClubIconQuestion(props: IconProps): JSX.Element {
  return (
    <svg {...baseProps(props)}>
      <circle cx='12' cy='12' r='8.5' />
      <path d='M9.6 9.4a2.5 2.5 0 014.8.8c0 1.6-2.4 2.1-2.4 3.4' />
      <circle cx='12' cy='17' r='.6' fill='currentColor' />
    </svg>
  );
}

export function ClubIconSpinner(props: IconProps): JSX.Element {
  const { className = 'h-4 w-4 animate-spin shrink-0', ...rest } = props;
  return (
    <svg {...baseProps({ ...rest, className })}>
      <path d='M12 3.5a8.5 8.5 0 108.5 8.5' />
    </svg>
  );
}
