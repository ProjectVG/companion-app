/** 오버레이 우클릭 메뉴(screens.md 6절). */
import type { MenuItemConstructorOptions } from 'electron'
import type { OverlayState } from '../../shared/ipc'

export function overlayMenu({ activity, voiceEnabled, perch, dock, actions }: {
  activity: OverlayState['activity']
  voiceEnabled: boolean
  perch: OverlayState['perch']
  dock: OverlayState['dock']
  actions: {
    input(): void
    activity(kind: 'focus' | 'rest' | 'idle', minutes: number): void
    voice(on: boolean): void
    perchFront(): void
    stepDown(): void
    toggleDock(): void
    resetScale(): void
    hide(): void
    leave(): void
  }
}): MenuItemConstructorOptions[] {
  const together: MenuItemConstructorOptions[] = activity === 'idle'
    ? [{ label: '같이 집중하기 (25분)', click: () => actions.activity('focus', 25) },
      { label: '같이 쉬기 (5분)', click: () => actions.activity('rest', 5) }]
    : [{ label: activity === 'focus' ? '집중 그만하기' : '쉬기 그만하기', click: () => actions.activity('idle', 0) }]
  return [
    { label: '말 걸기', accelerator: 'Control+Alt+Space', click: actions.input },
    ...together,
    { type: 'separator' },
    { type: 'separator' },
    perch === 'window'
      ? { label: '내려오기', click: actions.stepDown }
      : { label: '앞 창 위에 앉기', click: actions.perchFront, enabled: !dock },
    { label: dock ? '구석에서 나오기' : '구석에 숨기기', click: actions.toggleDock },
    { type: 'separator' },
    { label: '목소리', type: 'checkbox', checked: voiceEnabled, click: (item) => actions.voice(item.checked) },
    { label: '크기 초기화', click: actions.resetScale },
    { label: '숨기기', accelerator: 'Control+Alt+H', click: actions.hide },
    { label: '돌려보내기', click: actions.leave },
  ]
}
