import { useEffect, useRef, useState } from 'react'
import { BrandMark, Icon, IconButton } from '../components'
import { claimTour, TOUR_VERSION } from './release'
import './whatsNew.css'

const slides = [
  {
    title: 'Put the pill where you want it',
    description: 'Drag any pill button along the bottom or up either side. The pill snaps to the center of each edge. Keep dragging to move past it.',
    demo: <PillDemo />,
  },
  {
    title: 'Dictate without holding a key',
    description: 'Choose Hands-free in Settings → Shortcuts. Press your shortcut once to start dictating and again to finish, even in another app.',
    demo: <ShortcutDemo />,
  },
  {
    title: 'Fewer mix-ups between languages',
    description: 'Pick your languages in Settings → Dictation. If a transcript contains an unexpected writing system, Vocalis can try again using your languages.',
    demo: <LanguageDemo />,
  },
  {
    title: 'Use one key for speech and cleanup',
    description: 'In Settings → Models & keys, choose the same supported provider for speech and cleanup. Leave the cleanup key blank to reuse the speech key.',
    demo: (
      <div className="tour-example">
        <div><Icon name="mic" /> Speech to text <strong>OpenAI</strong></div>
        <div><Icon name="sparkle" /> Cleanup <strong>OpenAI</strong></div>
        <div className="tour-retry"><Icon name="check" /> Using the same API key</div>
      </div>
    ),
  },
  {
    title: 'Leave off the final period',
    description: 'For a more casual message, turn off “Add a full stop at the end” in Settings → General. Question marks and exclamation marks stay.',
    demo: (
      <div className="tour-example">
        <div>Add a full stop at the end <span className="tour-switch" /></div>
        <div className="tour-message">See you soon<span className="tour-original">.</span></div>
      </div>
    ),
  },
]

export function AutoWhatsNew({ version, onboarded, busy }: { version: string; onboarded: boolean; busy: boolean }) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (import.meta.env.DEV || (busy && onboarded)) return
    try {
      if (claimTour(version, onboarded, localStorage)) setOpen(true)
    } catch {
      // If storage is unavailable, keep the tour manual instead of repeating it every launch.
    }
  }, [version, onboarded, busy])
  return open ? <WhatsNew onClose={() => setOpen(false)} /> : null
}

export function WhatsNew({ onClose }: { onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [index, setIndex] = useState(0)
  const [play, setPlay] = useState(0)
  const slide = slides[index]!
  const last = index === slides.length - 1
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  const close = (): void => dialog.current?.close()

  return (
    <dialog
      ref={dialog}
      className="whats-new"
      aria-labelledby="tour-title"
      onClose={onClose}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft' && index > 0) setIndex(index - 1)
        if (event.key === 'ArrowRight' && !last) setIndex(index + 1)
      }}
    >
      <header>
        <BrandMark />
        <strong id="tour-title">What’s new in Vocalis</strong>
        <span>{import.meta.env.DEV ? 'Preview' : TOUR_VERSION}</span>
        <IconButton icon="close" label="Close tour" onClick={close} />
      </header>
      <div className="tour-scene">
        <div key={`${index}-${play}`} aria-hidden="true">{slide.demo}</div>
        <IconButton icon="refresh" label="Replay demo" onClick={() => setPlay(play + 1)} />
      </div>
      <div className="tour-copy" aria-live="polite" aria-atomic="true">
        <h2>{slide.title}</h2>
        <p>{slide.description}</p>
      </div>
      <footer>
        <span>{index + 1} of {slides.length}</span>
        <button type="button" className="button is-quiet" onClick={index ? () => setIndex(index - 1) : close}>
          {index ? 'Back' : 'Skip tour'}
        </button>
        <button type="button" className="button is-primary" onClick={last ? close : () => setIndex(index + 1)}>
          {last ? 'Done' : 'Next'}
        </button>
      </footer>
    </dialog>
  )
}

function PillDemo() {
  return (
    <svg viewBox="0 0 440 202" className="tour-desktop">
      <defs>
        <linearGradient id="tour-sky" x2="0" y2="1">
          <stop stopColor="#9898ca" /><stop offset=".62" stopColor="#ffc2a3" /><stop offset="1" stopColor="#ffdcad" />
        </linearGradient>
        <linearGradient id="tour-hill" x2="1" y2=".3">
          <stop stopColor="#575582" /><stop offset="1" stopColor="#a77f9b" />
        </linearGradient>
      </defs>
      <rect width="440" height="202" fill="url(#tour-sky)" />
      <circle cx="309" cy="85" r="32" fill="#fff1cd" />
      <path d="M0 128 Q66 110 126 116 T236 113 Q295 87 337 103 T440 78 V202H0" fill="#d89794" />
      <path d="M0 84 C84 86 128 160 234 138 S386 72 440 100V202H0" fill="url(#tour-hill)" />
      <path d="M0 135 C80 101 166 188 278 151 S390 112 440 127V202H0" fill="#4a476d" />
      <path d="M0 155 Q65 137 190 175 T440 146V202H0" fill="#2b2b4c" />
      <g className="tour-drag">
        <g className="tour-turn">
          <rect x="-32" y="-15" width="64" height="30" rx="15" fill="#1c1b19" stroke="#ffffff59" />
          <rect className="tour-snap" x="-35" y="-18" width="70" height="36" rx="18" stroke="#ff9d67" strokeWidth="3" fill="none" />
          <g transform="translate(-15 0)">
            <g className="tour-upright" stroke="white" fill="none" strokeWidth="1.6" strokeLinecap="round">
              <rect x="-2.7" y="-7" width="5.4" height="9" rx="2.7" />
              <path d="M-5.5 -1a5.5 5.5 0 0 0 11 0M0 5v2" />
            </g>
          </g>
          <circle cx="15" r="6" stroke="white" strokeWidth="1.5" fill="none" />
          <circle cx="15" r="3" fill="white" />
        </g>
        <path className="tour-pointer" d="M0 0l1 20 5-5 4 8 4-2-4-8 7-1z" fill="#171614" stroke="white" strokeWidth="1.5" strokeLinejoin="round" />
      </g>
    </svg>
  )
}

function ShortcutDemo() {
  return (
    <div className="tour-shortcut">
      <div className="tour-recording">
        <span className="tour-ready"><Icon name="mic" /> Ready</span>
        <span className="tour-wave">{[7, 14, 21, 12, 24, 16, 8].map((height) => <i key={height} style={{ height }} />)}</span>
        <span className="tour-finished"><Icon name="check" /> Done</span>
      </div>
      <div className="tour-keys"><kbd>⌃</kbd><kbd>⇧</kbd><kbd>H</kbd></div>
      <small>Example shortcut</small>
    </div>
  )
}

function LanguageDemo() {
  return (
    <div className="tour-language">
      <div><span>German</span><span>English</span><span>Russian</span></div>
      <div className="tour-sentence">
        <span className="tour-original">Guten <mark>모르겐</mark></span>
        <span className="tour-retry">Guten Morgen. <Icon name="check" /></span>
      </div>
    </div>
  )
}
