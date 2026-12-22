import type { ReactNode } from 'react'
import { shortcutLabels } from '@shared/keys'
import type { Platform, Shortcut } from '@undertone/core/types'
import { MARK_ACCENT, MARK_BOTTOM, MARK_STROKE, MARK_TOP, MARK_VIEW_BOX } from '../shared/brandMark'

/** The Vocalis mark. The top line takes the text colour, so it works in light and dark. */
export function BrandMark({ height = 14 }: { height?: number }) {
  return (
    <svg className="brand-mark" viewBox={MARK_VIEW_BOX} height={height} aria-hidden="true">
      <path d={MARK_BOTTOM} fill="none" stroke={MARK_ACCENT} strokeWidth={MARK_STROKE} strokeLinecap="round" strokeLinejoin="round" />
      <path d={MARK_TOP} fill="none" stroke="currentColor" strokeWidth={MARK_STROKE} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICONS[name]}
    </svg>
  )
}

const ICONS = {
  home: <path d="M3.5 9 10 3.5 16.5 9v7a.5.5 0 0 1-.5.5h-3.5v-4.5h-5v4.5H4a.5.5 0 0 1-.5-.5z" />,
  book: (
    <>
      <path d="M4.5 3.5h9a2 2 0 0 1 2 2v11h-9a2 2 0 0 1-2-2z" />
      <path d="M4.5 14.5a2 2 0 0 1 2-2h9M8 7h4.5" />
    </>
  ),
  bolt: <path d="M11 2.5 4.5 11H10l-1 6.5L15.5 9H10z" />,
  pen: (
    <>
      <path d="m13.5 3.5 3 3L7 16l-3.5.5L4 13z" />
      <path d="m11.5 5.5 3 3" />
    </>
  ),
  note: (
    <>
      <path d="M5 3.5h10a.5.5 0 0 1 .5.5v8.5l-4 4H5a.5.5 0 0 1-.5-.5V4a.5.5 0 0 1 .5-.5z" />
      <path d="M11.5 16.5v-4h4M7.5 7.5h5M7.5 10.5h3" />
    </>
  ),
  gear: (
    <>
      <circle cx="10" cy="10" r="2.5" />
      <path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4" />
    </>
  ),
  copy: (
    <>
      <rect x="7" y="7" width="9.5" height="9.5" rx="1.5" />
      <path d="M13 7V5a1.5 1.5 0 0 0-1.5-1.5H5A1.5 1.5 0 0 0 3.5 5v6.5A1.5 1.5 0 0 0 5 13h2" />
    </>
  ),
  trash: <path d="M4 5.5h12M8 5.5V4a.5.5 0 0 1 .5-.5h3a.5.5 0 0 1 .5.5v1.5M5.5 5.5l.6 10a1 1 0 0 0 1 1h5.8a1 1 0 0 0 1-1l.6-10M8.5 8.5v5M11.5 8.5v5" />,
  plus: <path d="M10 4v12M4 10h12" />,
  check: <path d="m4.5 10.5 3.5 3.5 7.5-8" />,
  search: (
    <>
      <circle cx="9" cy="9" r="5" />
      <path d="m13 13 3.5 3.5" />
    </>
  ),
  mic: (
    <>
      <rect x="7.5" y="2.5" width="5" height="9" rx="2.5" />
      <path d="M4.5 9.5a5.5 5.5 0 0 0 11 0M10 15v2.5" />
    </>
  ),
  stop: <rect x="5.5" y="5.5" width="9" height="9" rx="1.5" />,
  play: <path d="M6.5 4.5v11l9-5.5z" />,
  send: <path d="M3.5 10 16.5 4l-4 13-2.5-5.5zM10 11.5l6.5-7.5" />,
  users: (
    <>
      <circle cx="7.5" cy="7" r="2.5" />
      <path d="M2.5 16.5a5 5 0 0 1 10 0M13 4.8a2.5 2.5 0 0 1 0 4.4M14.5 12a5 5 0 0 1 3 4.5" />
    </>
  ),
  checklist: <path d="m3.5 5.5 1.5 1.5 2.5-3M3.5 11.5 5 13l2.5-3M10.5 6h6M10.5 12h6M10.5 16.5h6M3.5 16.5h3" />,
  pin: <path d="M12 2.5 17.5 8l-2 .5-3 3 .5 3.5L9 11l-5.5 5.5M9 11 5 7l3.500.5 3-3z" />,
  download: <path d="M10 3.500v9M6.500 9.500 10 13l3.500-3.500M4 16.500h12" />,
  upload: <path d="M10 13V4M6.500 7.500 10 4l3.500 3.500M4 16.500h12" />,
  refresh: <path d="M16 10a6 6 0 1 1-1.800-4.300M16.500 3.500v3h-3" />,
  calendar: (
    <>
      <rect x="3.5" y="4.5" width="13" height="12" rx="1.5" />
      <path d="M3.5 8.500h13M7 3v3M13 3v3" />
    </>
  ),
  sparkle: <path d="M10 3.500 11.500 8.500 16.500 10 11.500 11.500 10 16.500 8.500 11.500 3.500 10 8.500 8.500zM15.500 3v3M14 4.500h3" />,
  folder: <path d="M3.500 6a1 1 0 0 1 1-1H8l1.500 2h6a1 1 0 0 1 1 1v6.500a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" />,
  record: <circle cx="10" cy="10" r="4.500" fill="currentColor" stroke="none" />,
  close: <path d="m5.500 5.500 9 9M14.500 5.500l-9 9" />,
  external: <path d="M11.500 3.500h5v5M16.500 3.500 9 11M14 11.500v4a1 1 0 0 1-1 1H4.500a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h4" />,
  link: (
    <>
      <path d="M8.500 11.500a3.500 3.500 0 0 0 5 0l2.500-2.500a3.500 3.500 0 0 0-5-5l-1 1" />
      <path d="M11.500 8.500a3.500 3.500 0 0 0-5 0L4 11a3.500 3.500 0 0 0 5 5l1-1" />
    </>
  ),
  translate: (
    <>
      <path d="M3 5h8M7 3.500V5M9.500 5c-.600 3-2.600 5.300-5.500 6.500M5 7.500c.800 1.600 2 2.700 3.500 3.300" />
      <path d="m10 16.500 3-7 3 7M11.200 14h3.600" />
    </>
  ),
} satisfies Record<string, ReactNode>

export type IconName = keyof typeof ICONS

export function Keys({ shortcut, platform }: { shortcut: Shortcut; platform: Platform }) {
  if (shortcut.length === 0) return <span className="muted">Not set</span>
  return (
    <span className="keys">
      {shortcutLabels(shortcut, platform).map((label) => (
        <kbd key={label}>{label}</kbd>
      ))}
    </span>
  )
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange(next: boolean): void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={checked ? 'toggle is-on' : 'toggle'}
      onClick={() => onChange(!checked)}
    >
      <span className="toggle-knob" />
    </button>
  )
}

/** One labelled setting: text on the left, its control on the right. */
export function Row({ title, detail, children }: { title: string; detail?: ReactNode; children: ReactNode }) {
  return (
    <div className="row">
      <div className="row-text">
        <div className="row-title">{title}</div>
        {detail && <div className="row-detail">{detail}</div>}
      </div>
      <div className="row-control">{children}</div>
    </div>
  )
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="section">
      <h2>{title}</h2>
      <div className="card">{children}</div>
    </section>
  )
}

export function Page({ title, lead, actions, children }: { title: string; lead?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>{title}</h1>
          {lead && <p className="lead">{lead}</p>}
        </div>
        {actions && <div className="page-actions">{actions}</div>}
      </header>
      {children}
    </div>
  )
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-title">{title}</div>
      {children && <div className="empty-detail">{children}</div>}
    </div>
  )
}

export function IconButton({ icon, label, onClick, danger }: { icon: IconName; label: string; onClick(): void; danger?: boolean }) {
  return (
    <button type="button" className={danger ? 'icon-button is-danger' : 'icon-button'} title={label} aria-label={label} onClick={onClick}>
      <Icon name={icon} />
    </button>
  )
}
