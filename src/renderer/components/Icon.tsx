export type IconName = 'today' | 'library' | 'settings'

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.5,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  } as const

  if (name === 'today') {
    return (
      <svg {...common}>
        <circle cx="8" cy="8" r="6" />
        <circle cx="8" cy="8" r="2" fill="currentColor" stroke="none" />
      </svg>
    )
  }

  if (name === 'library') {
    return (
      <svg {...common}>
        <rect x="2.5" y="2" width="11" height="12" rx="1.5" />
        <path d="M5 5.5h6M5 8h6M5 10.5h3.5" />
      </svg>
    )
  }

  return (
    <svg {...common}>
      <path d="M2.5 5h6M12 5h1.5M2.5 11h1.5M7.5 11h6" />
      <circle cx="10.5" cy="5" r="1.5" />
      <circle cx="5.5" cy="11" r="1.5" />
    </svg>
  )
}
