import { Menu, nativeImage, Tray } from 'electron'
import type { WindowManager } from '../windows/manager'

/** 아이콘 자산이 생기기 전까지 쓰는 16×16 원(BGRA). */
function placeholderIcon() {
  const size = 16
  const pixels = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (Math.hypot(x - 7.5, y - 7.5) <= 7) pixels.set([0x5c, 0x7a, 0xd9, 0xff], (y * size + x) * 4)
    }
  }
  return nativeImage.createFromBitmap(pixels, { width: size, height: size })
}

export interface TrayActions {
  appName: () => string
  /** 캐릭터가 지금 하는 일. */
  presence: () => string
  toggleOverlay: () => void
  voiceEnabled: () => boolean
  setVoice: (on: boolean) => void
  dnd: () => boolean
  setDnd: (on: boolean) => void
  quit: () => void
}

export function createTray(windows: WindowManager, actions: TrayActions): { tray: Tray; refresh: (unread: number) => void } {
  const tray = new Tray(placeholderIcon())
  const menu = () => Menu.buildFromTemplate([
    { label: '열기', click: () => windows.open('app') },
    { label: '같이 있기', click: actions.toggleOverlay },
    { label: '목소리', type: 'checkbox', checked: actions.voiceEnabled(), click: (item) => actions.setVoice(item.checked) },
    { label: '방해 금지', type: 'checkbox', checked: actions.dnd(), click: (item) => actions.setDnd(item.checked) },
    { type: 'separator' },
    { label: '끝내기', click: actions.quit },
  ])
  const refresh = (unread: number) => {
    const doing = actions.presence()
    tray.setToolTip([actions.appName(), unread ? `안 읽은 메시지 ${unread}개` : doing].filter(Boolean).join(' · '))
    tray.setContextMenu(menu())
  }
  refresh(0)
  tray.on('click', () => windows.open('app'))
  return { tray, refresh }
}
