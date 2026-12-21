/** 창 4개의 생성과 배포 대상 관리. 모든 창은 sandbox·contextIsolation이고 이동·새 창을 막는다. */
import { BrowserWindow, screen, type BrowserWindowConstructorOptions, type Rectangle, type WebContents } from 'electron'
import { join } from 'node:path'
import type { WindowKind } from '../../shared/ipc'
import { isAvatarPage } from './avatar-page'

export class WindowManager {
  private readonly windows = new Map<WindowKind, BrowserWindow>()
  quitting = false

  open(kind: WindowKind): BrowserWindow {
    const existing = this.windows.get(kind)
    if (existing) {
      if (kind === 'overlay' || kind === 'ringing') existing.showInactive()
      else {
        existing.show()
        existing.focus()
      }
      return existing
    }
    const window = new BrowserWindow({
      ...inTestDisplay(kind, windowOptions(kind)),
      show: false,
      paintWhenInitiallyHidden: true,
      webPreferences: {
        preload: join(__dirname, `../preload/${kind}.js`),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        // 시험 화면 규칙에서 숨긴 창도 계속 그린다.
        backgroundThrottling: !testDisplay(),
      },
    })
    this.windows.set(kind, window)
    // 시험 화면 규칙에서는 소리를 내지 않는다(가짜 음성이 스피커로 나오면 사용자가 괴롭다). 립싱크 분석은 음소거 전 신호를 읽는다.
    if (testDisplay()) window.webContents.setAudioMuted(true)
    guardTestWindow(window, kind)
    window.setMenuBarVisibility(false)
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    window.webContents.on('will-frame-navigate', (event) => {
      if (!event.isMainFrame && !isAvatarPage(event.url, window.webContents.getURL())) event.preventDefault()
    })
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.once('ready-to-show', () => {
      if (kind === 'overlay' || kind === 'ringing' || quiet()) window.showInactive()
      else window.show()
    })
    // 메인 창을 닫으면 트레이로 숨는다.
    window.on('close', (event) => {
      if (kind === 'app' && !this.quitting) {
        event.preventDefault()
        window.hide()
      }
    })
    window.on('closed', () => {
      if (this.windows.get(kind) === window) this.windows.delete(kind)
    })
    const devUrl = process.env.ELECTRON_RENDERER_URL
    if (devUrl) void window.loadURL(`${devUrl}/${kind}/index.html`)
    else void window.loadFile(join(__dirname, `../renderer/${kind}/index.html`))
    return window
  }

  /** 파괴할 창을 목록에서 뺀다. */
  forget(kind: WindowKind): void {
    this.windows.delete(kind)
  }

  get(kind: WindowKind): BrowserWindow | undefined {
    return this.windows.get(kind)
  }

  toggle(kind: WindowKind): void {
    const window = this.windows.get(kind)
    if (window?.isVisible()) window.close()
    else this.open(kind)
  }

  kindOf(contents: WebContents): WindowKind | null {
    for (const [kind, window] of this.windows) {
      if (!window.isDestroyed() && window.webContents === contents) return kind
    }
    return null
  }

  send(kinds: WindowKind[], channel: string, payload: unknown): void {
    for (const kind of kinds) {
      const window = this.windows.get(kind)
      if (window && !window.isDestroyed()) window.webContents.send(channel, payload)
    }
  }
}

/** 시험용(COMPANION_TEST_DISPLAY=secondary): 사용자가 쓰는 주 화면과 포커스를 건드리지 않게 보조 모니터에 포커스 없이 띄운다. */
const quiet = (): boolean => testDisplay() === 'secondary'

function windowOptions(kind: WindowKind): BrowserWindowConstructorOptions {
  const primary = screen.getPrimaryDisplay()
  const area = (quiet() ? screen.getAllDisplays().find((display) => display.id !== primary.id) ?? primary : primary).workArea
  const corner = (width: number, height: number) =>
    ({ width, height, x: area.x + area.width - width - 24, y: area.y + area.height - height })
  const floating = { frame: false, resizable: false, maximizable: false, fullscreenable: false, alwaysOnTop: true }
  switch (kind) {
    case 'app':
      return { width: 1100, height: 760, minWidth: 760, minHeight: 560, title: '서하', ...(quiet() ? { x: area.x + 20, y: area.y + 20 } : {}) }
    case 'overlay':
      return { ...corner(420, 640), ...floating, transparent: true, hasShadow: false, skipTaskbar: true,
        backgroundColor: '#00000000' }
    case 'call':
      return { width: 480, height: 720, title: '서하와 통화', backgroundColor: '#1b1a22', ...(quiet() ? { x: area.x + 20, y: area.y + 20 } : {}) }
    case 'ringing':
      return { ...corner(340, 150), ...floating, skipTaskbar: true }
  }
}

/**
 * 시험 화면 규칙(COMPANION_TEST_DISPLAY). 시험이 사용자의 주 화면을 가리지 않도록 한다.
 *  - secondary: 모든 창을 주 디스플레이가 아닌 디스플레이의 작업 영역 안에 두고 showInactive로만 띄운다.
 *  - hidden: 창을 띄우지 않는다(캡처는 webContents.capturePage).
 * 보조 디스플레이가 없으면 secondary도 hidden처럼 동작한다. 값이 없으면 평소와 같다.
 */
export function testDisplay(): 'secondary' | 'hidden' | null {
  const mode = process.env.COMPANION_TEST_DISPLAY
  if (mode !== 'secondary' && mode !== 'hidden') return null
  if (mode === 'secondary' && !secondaryArea()) return 'hidden'
  return mode
}

function secondaryArea(): Rectangle | null {
  const primary = screen.getPrimaryDisplay().id
  return screen.getAllDisplays().find((display) => display.id !== primary)?.workArea ?? null
}

/** 사각형을 보조 디스플레이의 작업 영역 안으로 넣는다(크기도 작업 영역에 맞춘다). */
export function clampToArea(rect: Rectangle, area: Rectangle): Rectangle {
  const width = Math.min(rect.width, area.width)
  const height = Math.min(rect.height, area.height)
  return {
    width,
    height,
    x: Math.min(Math.max(rect.x, area.x), area.x + area.width - width),
    y: Math.min(Math.max(rect.y, area.y), area.y + area.height - height),
  }
}

function inTestDisplay(kind: WindowKind, options: BrowserWindowConstructorOptions): BrowserWindowConstructorOptions {
  // 오버레이는 windowOptions가 이미 보조 디스플레이의 구석에 둔다.
  if (kind === 'overlay') return options
  const area = testDisplay() === 'secondary' ? secondaryArea() : null
  if (!area) return options
  const rect = clampToArea({ x: area.x, y: area.y, width: options.width ?? 1100, height: options.height ?? 760 }, area)
  return { ...options, ...rect }
}

/**
 * 오버레이는 구석에 숨거나 가장자리에 걸칠 수 있어야 하므로 작업 영역 안에 가두지 않고,
 * 주 디스플레이와 겹칠 때만 작업 영역 안으로 넣는다(보조 디스플레이의 바깥쪽으로 나가는 것은 어느 화면에도 보이지 않는다).
 */
function fit(kind: WindowKind, rect: Rectangle, area: Rectangle): Rectangle {
  if (kind !== 'overlay') return clampToArea(rect, area)
  const primary = screen.getPrimaryDisplay().bounds
  const overlaps = rect.x < primary.x + primary.width && rect.x + rect.width > primary.x
    && rect.y < primary.y + primary.height && rect.y + rect.height > primary.y
  return overlaps ? clampToArea(rect, area) : rect
}

function guardTestWindow(window: BrowserWindow, kind: WindowKind): void {
  const mode = testDisplay()
  if (!mode) return
  const place = () => {
    const area = secondaryArea()
    return mode === 'secondary' && area ? area : null
  }
  const setBounds = window.setBounds.bind(window)
  const showInactive = window.showInactive.bind(window)
  window.setBounds = (bounds, animate) => {
    const area = place()
    if (area) setBounds(fit(kind, { ...window.getBounds(), ...bounds }, area), animate)
    // hidden: 창은 끝까지 보이지 않으므로 위치를 그대로 받아 준다(앉기·구석 같은 위치 논리를 시험하려면 필요하다).
    else if (mode === 'hidden') setBounds({ ...window.getBounds(), ...bounds }, animate)
  }
  const show = () => {
    const area = place()
    if (!area) return
    setBounds(fit(kind, window.getBounds(), area))
    showInactive()
  }
  window.show = show
  window.showInactive = show
  window.focus = () => undefined
}
