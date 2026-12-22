import { join } from 'node:path'
import { BrowserWindow, screen, shell, type Display, type Point } from 'electron'
import { APP_NAME } from '@undertone/core/defaults'
import type { PillEdge, PillLayout } from '@shared/ipc'
import { fullScreenSpaces } from './fullScreenSpaces'

const PRELOAD = join(__dirname, '../preload/index.js')

const PILL_LAYOUTS = {
  controls: { width: 190, height: 88 },
  details: { width: 460, height: 150 },
}
const SIDE_LAYOUTS = {
  controls: { width: 250, height: 180 },
  details: { width: 460, height: 180 },
}
/** Gap between the pill and its screen edge. */
const PILL_MARGIN = 18
/** The stage adds 6px of padding, leaving 12pt to the usable edge on macOS. */
const PILL_SCREEN_MARGIN = 6
const pillMargin = process.platform === 'darwin' ? PILL_SCREEN_MARGIN : PILL_MARGIN

const CENTER_SNAP_DISTANCE = 20
const CENTER_RELEASE_DISTANCE = 34

export type PillPosition = { edge: PillEdge; fraction: number }

/** Old numeric positions and named anchors were all along the bottom. */
export function savedPillPosition(value: unknown): PillPosition {
  if (value === 'left') return { edge: 'bottom', fraction: 0 }
  if (value === 'right') return { edge: 'bottom', fraction: 1 }
  if (typeof value === 'number') value = { edge: 'bottom', fraction: value }
  if (value && typeof value === 'object' && 'edge' in value && 'fraction' in value) {
    const { edge, fraction } = value
    if (edge === 'bottom' || edge === 'left' || edge === 'right') {
      if (typeof fraction === 'number' && fraction >= 0 && fraction <= 1) return { edge, fraction }
    }
  }
  return { edge: 'bottom', fraction: 0.5 }
}

function load(window: BrowserWindow, page: 'pill' | 'hub' | 'answer' | 'links' | 'call'): void {
  const devServer = process.env.ELECTRON_RENDERER_URL
  if (devServer) void window.loadURL(`${devServer}/${page}/index.html`)
  else void window.loadFile(join(__dirname, `../renderer/${page}/index.html`))
}

function lockDown(window: BrowserWindow): void {
  // The app only ever shows its own bundled pages; anything else opens in the browser.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, url) => {
    // Reloading the current page (dev hot reload) is fine; going anywhere else is not.
    if (url.split('#')[0] !== window.webContents.getURL().split('#')[0]) event.preventDefault()
  })
}

/**
 * The floating status pill. It also owns the microphone, so it exists for the whole life of
 * the app and must never take focus away from the app being dictated into.
 */
export function createPillWindow(): BrowserWindow {
  const window = new BrowserWindow({
    ...PILL_LAYOUTS.controls,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    // A non-activating panel on macOS: it can sit above full-screen apps without stealing focus.
    ...(process.platform === 'darwin' ? { type: 'panel' as const } : {}),
    webPreferences: {
      preload: PRELOAD,
      sandbox: true,
      contextIsolation: true,
      // Audio capture must keep running while the window is not visible.
      backgroundThrottling: false,
    },
  })
  window.setAlwaysOnTop(true, 'screen-saver')
  // Without `skipTransformProcessType`, macOS briefly turns the app into a background agent and
  // the Dock icon flickers.
  window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
  window.setIgnoreMouseEvents(true)
  lockDown(window)
  load(window, 'pill')
  window.once('ready-to-show', () => window.showInactive())
  return window
}

export function draggedPillPosition(
  cursor: Point,
  offset: Point,
  area: Display['workArea'],
  previous?: PillPosition,
): PillPosition {
  const x = cursor.x - area.x
  const y = cursor.y - area.y
  const side = x < area.width / 2 ? 'left' : 'right'
  const sideDistance = Math.min(x, area.width - x)
  const bottomDistance = area.height - y
  // Keep the current edge through small diagonal movements at a corner.
  const onSide = previous?.edge === side
  const nearSide = onSide
    ? sideDistance <= 128 && sideDistance - 24 < bottomDistance
    : sideDistance <= 96 && sideDistance + 40 < bottomDistance
  const edge = nearSide ? side : 'bottom'
  const length = edge === 'bottom' ? area.width : area.height
  const centre = edge === 'bottom' ? x - offset.x : y - offset.y
  const locked = previous?.edge === edge && previous.fraction === 0.5
  const radius = locked ? CENTER_RELEASE_DISTANCE : CENTER_SNAP_DISTANCE
  const fraction = Math.abs(centre - length / 2) <= radius ? 0.5 : Math.max(0, Math.min(1, centre / length))
  return { edge, fraction }
}

/** Keep the entire panel on screen, even when a wider message temporarily appears. */
export function pillBounds(
  area: Display['workArea'],
  margin: number,
  position: PillPosition,
  layout: PillLayout = 'controls',
): Display['bounds'] {
  const { edge, fraction } = position
  const bottom = edge === 'bottom'
  const { width, height } = bottom ? PILL_LAYOUTS[layout] : SIDE_LAYOUTS[layout]
  const along = (length: number, size: number): number =>
    Math.max(margin, Math.min(length * fraction - size / 2, length - size - margin))
  return {
    x: Math.round(area.x + (bottom ? along(area.width, width) : edge === 'left' ? margin : area.width - width - margin)),
    y: Math.round(area.y + (bottom ? area.height - height - margin : along(area.height, height))),
    width,
    height,
  }
}

/** Whether a display is showing a full-screen app's Space (macOS only; from the native helper). */
export type FullScreenCheck = (display: Display) => boolean

const reportedFullScreen: FullScreenCheck = (display) => fullScreenSpaces.isFullScreen(display.bounds)

/**
 * The area the pill docks to. The work area ends at the Dock (or taskbar), so the
 * pill is never hidden behind it. But on macOS the work area belongs to the display, not the
 * Space: a full-screen Space shows no Dock, so there the pill goes down to the screen's edge.
 */
export function pillArea(display: Display, fullScreen: FullScreenCheck = reportedFullScreen): Display['workArea'] {
  return process.platform === 'darwin' && fullScreen(display) ? display.bounds : display.workArea
}

/**
 * Places the pill on the chosen edge of a display: the one given, or whichever display the pointer
 * is on (also when the given one is no longer connected). Returns the display it was put on.
 */
export function positionPill(
  window: BrowserWindow,
  displayId: number | null,
  position: PillPosition,
  layout: PillLayout = 'controls',
): number | null {
  if (window.isDestroyed()) return null
  const display =
    (displayId !== null ? screen.getAllDisplays().find((candidate) => candidate.id === displayId) : undefined) ??
    screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  placePillInArea(window, pillArea(display), position, layout)
  return display.id
}

export function placePillInArea(
  window: BrowserWindow,
  area: Display['workArea'],
  position: PillPosition,
  layout: PillLayout,
): void {
  const current = window.getBounds()
  const bounds = pillBounds(area, pillMargin, position, layout)
  // Rewriting the same bounds every time would make the window server do needless work.
  if (current.x !== bounds.x || current.y !== bounds.y || current.width !== bounds.width || current.height !== bounds.height) {
    window.setBounds(bounds)
  }
}

const ANSWER_SIZE = { width: 460, height: 340 }

/** A small floating card for the answer to a question about the screen. Shown without taking focus. */
export function createAnswerWindow(): BrowserWindow {
  const window = new BrowserWindow({
    ...ANSWER_SIZE,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    ...(process.platform === 'darwin' ? { type: 'panel' as const } : {}),
    webPreferences: { preload: PRELOAD, sandbox: true, contextIsolation: true },
  })
  window.setAlwaysOnTop(true, 'floating')
  lockDown(window)
  load(window, 'answer')
  window.once('ready-to-show', () => showAnswerWindow(window))
  return window
}

/** Places the answer just above the pill, on whichever display the pointer is on, and shows it. */
export function showAnswerWindow(window: BrowserWindow, fullScreen: FullScreenCheck = reportedFullScreen): void {
  if (window.isDestroyed()) return
  // The same area as the pill's, so it stays just above the pill in a full-screen Space too.
  const workArea = pillArea(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()), fullScreen)
  window.setBounds({
    x: Math.round(workArea.x + (workArea.width - ANSWER_SIZE.width) / 2),
    y: Math.round(workArea.y + workArea.height - ANSWER_SIZE.height - PILL_LAYOUTS.details.height - PILL_MARGIN),
    ...ANSWER_SIZE,
  })
  window.showInactive()
}

const PICKER_SIZE = { width: 460, height: 460 }
/** Gap between the pointer and the picker. */
const PICKER_OFFSET = 14

/**
 * The copied-link picker: a small floating panel opened from the shortcut, the pill or the tray.
 * Unlike the answer window it takes focus, because it is driven from the keyboard.
 */
export function createLinksWindow(): BrowserWindow {
  const window = new BrowserWindow({
    ...PICKER_SIZE,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    title: 'Copied links',
    ...(process.platform === 'darwin' ? { type: 'panel' as const } : {}),
    webPreferences: { preload: PRELOAD, sandbox: true, contextIsolation: true },
  })
  window.setAlwaysOnTop(true, 'floating')
  window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
  lockDown(window)
  load(window, 'links')
  return window
}

/** Where the picker goes: just below and centred on the pointer, kept inside the display. */
export function pickerBounds(
  cursor: { x: number; y: number },
  workArea: { x: number; y: number; width: number; height: number },
  size: { width: number; height: number } = PICKER_SIZE,
): { x: number; y: number; width: number; height: number } {
  const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(value, max))
  const x = clamp(cursor.x - size.width / 2, workArea.x, workArea.x + workArea.width - size.width)
  const below = cursor.y + PICKER_OFFSET
  const above = cursor.y - PICKER_OFFSET - size.height
  const y = below + size.height <= workArea.y + workArea.height ? below : clamp(above, workArea.y, workArea.y + workArea.height - size.height)
  return { x: Math.round(x), y: Math.round(y), ...size }
}

/** Shows the picker next to the pointer, focused. */
export function showLinksWindow(window: BrowserWindow): void {
  if (window.isDestroyed()) return
  const cursor = screen.getCursorScreenPoint()
  const { workArea } = screen.getDisplayNearestPoint(cursor)
  window.setBounds(pickerBounds(cursor, workArea))
  window.show()
  window.focus()
}

const CALL_CARD_SIZE = { width: 380, height: 168 }
/** Gap between the card and the corner of the usable screen area. */
const CALL_CARD_MARGIN = 12

/**
 * The "Meeting detected" card: a small panel in the top-right corner that offers notes for a
 * call. It never takes focus, so whatever the user is doing in the call app carries on.
 */
export function createCallCardWindow(): BrowserWindow {
  const window = new BrowserWindow({
    ...CALL_CARD_SIZE,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    title: 'Meeting detected',
    ...(process.platform === 'darwin' ? { type: 'panel' as const } : {}),
    webPreferences: { preload: PRELOAD, sandbox: true, contextIsolation: true },
  })
  window.setAlwaysOnTop(true, 'floating')
  window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
  lockDown(window)
  load(window, 'call')
  return window
}

/** Shows the card in the top-right corner of the display the pointer is on, without focusing it. */
export function showCallCard(window: BrowserWindow): void {
  if (window.isDestroyed()) return
  const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  window.setBounds({
    x: Math.round(workArea.x + workArea.width - CALL_CARD_SIZE.width - CALL_CARD_MARGIN),
    y: Math.round(workArea.y + CALL_CARD_MARGIN),
    ...CALL_CARD_SIZE,
  })
  window.showInactive()
}

/** The main window: history, dictionary, snippets, style, notes and settings. */
export function createHubWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1040,
    height: 720,
    minWidth: 820,
    minHeight: 560,
    show: false,
    title: APP_NAME,
    backgroundColor: '#f6f5f2',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    autoHideMenuBar: true,
    webPreferences: {
      preload: PRELOAD,
      sandbox: true,
      contextIsolation: true,
    },
  })
  lockDown(window)
  load(window, 'hub')
  window.once('ready-to-show', () => window.show())
  return window
}
