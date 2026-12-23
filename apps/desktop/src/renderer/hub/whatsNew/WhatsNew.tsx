import { useEffect, useRef, useState } from 'react'
import { BrandMark, Icon, IconButton } from '../components'
import { claimTour, TOUR_VERSION } from './release'
import './whatsNew.css'

const slides = [
  {
    title: 'Meeting notes without touching your dictation',
    description: 'Both now have their own switch in Settings → Models & keys. Turn on only “Use for meetings” to get notes and to-dos while your dictations are typed as you said them.',
    demo: (
      <div className="tour-example">
        <div>Clean up dictation <span className="tour-switch" /></div>
        <div>Use for meetings <span className="tour-switch is-on" /></div>
        <div className="tour-retry"><Icon name="check" /> Notes and to-dos still written</div>
      </div>
    ),
  },
  {
    title: 'Polish only when you want it',
    description: 'Once a model is set up, Polish, command mode and screen questions work even with both switches off. Dictate freely, then press your Polish shortcut to tidy the text.',
    demo: <PolishDemo />,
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

function PolishDemo() {
  return (
    <div className="tour-polish">
      <div className="tour-sentence">
        <span className="tour-original">um so see you at ten</span>
        <span className="tour-retry">See you at ten. <Icon name="check" /></span>
      </div>
      <div className="tour-keys"><kbd>⌃</kbd><kbd>⌥</kbd></div>
      <small>Example Polish shortcut</small>
    </div>
  )
}
