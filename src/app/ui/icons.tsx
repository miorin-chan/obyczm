import type { ReactNode } from 'react'

const icon = (drawing: ReactNode) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {drawing}
  </svg>
)

export const ICONS = {
  down: icon(<path d="m4.5 6.5 3.5 3.5 3.5-3.5" />),
  left: icon(<path d="M9.5 4.5 6 8l3.5 3.5" />),
  right: icon(<path d="M6.5 4.5 10 8l-3.5 3.5" />),
  play: icon(<path d="M5.5 3.8v8.4L12 8z" fill="currentColor" />),
  pause: icon(<path d="M6 4v8M10 4v8" strokeWidth="2" />),
  minus: icon(<path d="M4 8h8" />),
  plus: icon(<path d="M4 8h8M8 4v8" />),
  fit: icon(<path d="M9.5 3H13v3.5M13 3 9.2 6.8M6.5 13H3V9.5M3 13l3.8-3.8" />),
  fold: icon(<path d="M3 3.5v9M13 5.5 10.5 8l2.5 2.5M10.5 8H6" />),
  changes: icon(<path d="M3 5h5M5.5 2.5v5M3 12h5M11 3.5v9" />),
  settings: icon(<><path d="M2.5 5h5.4M12 5h1.5M2.5 11H4M8.1 11h5.4" /><circle cx="10" cy="5" r="2" /><circle cx="6" cy="11" r="2" /></>),
  check: icon(<path d="m3.5 8.5 3 3 6-6.5" />),
} as const
