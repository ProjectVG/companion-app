import { Menu, Tray } from 'electron'
import type { WindowManager } from '../windows/manager'

export interface TrayActions {
  appName: () => string
  /** 캐릭터가 지금 하는 일. */
  presence: () => string
  /** 없으면 같이 있기 항목을 두지 않는다. */
  toggleOverlay?: () => void
  voiceEnabled: () => boolean
  setVoice: (on: boolean) => void
  dnd: () => boolean
  setDnd: (on: boolean) => void
  quit: () => void
}

export function createTray(windows: WindowManager, icon: string, actions: TrayActions): { tray: Tray; refresh: (unread: number) => void } {
  const tray = new Tray(icon)
  const menu = () => Menu.buildFromTemplate([
    { label: '열기', click: () => windows.open('app') },
    ...(actions.toggleOverlay ? [{ label: '같이 있기', click: actions.toggleOverlay }] : []),
    { label: '음성 사용', type: 'checkbox', checked: actions.voiceEnabled(), click: (item) => actions.setVoice(item.checked) },
    { label: '방해 금지', type: 'checkbox', checked: actions.dnd(), click: (item) => actions.setDnd(item.checked) },
    { type: 'separator' },
    { label: '종료', click: actions.quit },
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
