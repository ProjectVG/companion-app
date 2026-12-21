/** 창 4개의 생성과 배포 대상 관리. 모든 창은 sandbox·contextIsolation이고 이동·새 창을 막는다. */
import { BrowserWindow, screen, type BrowserWindowConstructorOptions, type WebContents } from 'electron'
import { join } from 'node:path'
import type { WindowKind } from '../../shared/ipc'
import { isAvatarPage } from './avatar-page'
import { placeOnSecondary, revealOnSecondary, testDisplay } from './test-display'

export class WindowManager {
  private readonly windows = new Map<WindowKind, BrowserWindow>()
  quitting = false

  open(kind: WindowKind): BrowserWindow {
    const existing = this.windows.get(kind)
    if (existing) {
      if (testDisplay()) revealOnSecondary(existing)
      else if (kind === 'overlay' || kind === 'ringing') existing.showInactive()
      else {
        existing.show()
        existing.focus()
      }
      return existing
    }
    const window = new BrowserWindow({
      ...windowOptions(kind),
      show: false,
      webPreferences: {
        preload: join(__dirname, `../preload/${kind}.js`),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: !testDisplay(),   // 숨겨 둔 시험 창도 그림을 그린다
      },
    })
    this.windows.set(kind, window)
    window.setMenuBarVisibility(false)
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    window.webContents.on('will-frame-navigate', (event) => {
      if (!event.isMainFrame && !isAvatarPage(event.url, window.webContents.getURL())) event.preventDefault()
    })
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    if (testDisplay()) placeOnSecondary(window)
    window.once('ready-to-show', () => {
      if (testDisplay()) revealOnSecondary(window)
      else if (kind === 'overlay' || kind === 'ringing') window.showInactive()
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

function windowOptions(kind: WindowKind): BrowserWindowConstructorOptions {
  const area = screen.getPrimaryDisplay().workArea
  const corner = (width: number, height: number) =>
    ({ width, height, x: area.x + area.width - width - 24, y: area.y + area.height - height })
  const floating = { frame: false, resizable: false, maximizable: false, fullscreenable: false, alwaysOnTop: true }
  switch (kind) {
    case 'app':
      return { width: 1100, height: 760, minWidth: 760, minHeight: 560, title: '서하' }
    case 'overlay':
      return { ...corner(420, 640), ...floating, transparent: true, hasShadow: false, skipTaskbar: true,
        backgroundColor: '#00000000' }
    case 'call':
      return { width: 480, height: 720, title: '서하와 통화', backgroundColor: '#1b1a22' }
    case 'ringing':
      return { ...corner(340, 150), ...floating, skipTaskbar: true }
  }
}
