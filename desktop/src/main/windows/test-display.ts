/**
 * 시험·캡처 전용(COMPANION_TEST_DISPLAY=secondary): 창을 주 화면에 띄우지 않는다.
 * 보조 디스플레이가 있으면 그 안에 놓고 포커스 없이 보이게 하고, 없으면 끝까지 숨겨 둔다(capturePage로 캡처).
 * 소유자가 같은 PC에서 다른 작업을 하는 동안에도 앱을 돌려 보기 위한 것이다.
 */
import { screen, type BrowserWindow } from 'electron'

export const testDisplay = (): boolean => process.env.COMPANION_TEST_DISPLAY === 'secondary'

/** 보조 디스플레이(주 화면이 아닌 것). 없으면 null. */
function secondary(): Electron.Display | null {
  const primary = screen.getPrimaryDisplay().id
  return screen.getAllDisplays().find((display) => display.id !== primary) ?? null
}

/** 만든 직후 부른다. 보조 화면 안으로 옮기고, 창이 화면보다 크면 줄인다. */
export function placeOnSecondary(window: BrowserWindow): void {
  const display = secondary()
  if (!display) return
  const { x, y, width, height } = display.workArea
  const size = window.getBounds()
  const w = Math.min(size.width, width)
  const h = Math.min(size.height, height)
  window.setBounds({ x: x + Math.floor((width - w) / 2), y: y + Math.floor((height - h) / 2), width: w, height: h })
}

/** 보여 주는 대신 부른다. 보조 화면이 없으면 아무것도 보이지 않는다. */
export function revealOnSecondary(window: BrowserWindow): void {
  if (secondary()) window.showInactive()
}
