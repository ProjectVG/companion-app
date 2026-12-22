/**
 * 다른 프로그램의 창 위치를 읽는다(koffi로 user32·dwmapi). 오버레이가 창 가장자리에 앉고(O3),
 * 그 창을 끌면 따라 움직이기 위해서다. 읽기만 하고 창을 건드리지 않는다.
 * 좌표는 호출한 쪽이 준 `toDip`으로 DIP로 바꾼다(물리 픽셀 → 모니터 배율).
 */
import koffi from 'koffi'
import type { Rect } from '../overlay/geometry'

export interface LedgeWindow {
  id: number
  rect: Rect
}

export interface WindowProbe {
  /** 위(앞)쪽 창부터. 보이고, 접히지 않았고, 최대화가 아니며, 이 앱의 창이 아닌 최상위 창. */
  list(): LedgeWindow[]
  /** 그 창이 지금도 앉을 수 있는 자리면 위치. 닫히거나 접히거나 최대화되면 null. */
  rectOf(id: number): Rect | null
}

const GW_HWNDNEXT = 2
const GWL_EXSTYLE = -20
const WS_EX_TOOLWINDOW = 0x80
const WS_EX_NOACTIVATE = 0x08000000
const DWMWA_EXTENDED_FRAME_BOUNDS = 9
const DWMWA_CLOAKED = 14
/** 너무 작은 창(알림·툴팁)에는 앉지 않는다. */
const MIN_WIDTH = 160
const MIN_HEIGHT = 80

export function windowProbe(options: { toDip: (rect: Rect) => Rect; ownPid?: number }): WindowProbe {
  if (process.platform !== 'win32') return { list: () => [], rectOf: () => null }
  try {
    const user32 = koffi.load('user32.dll')
    const dwm = koffi.load('dwmapi.dll')
    const kernel = koffi.load('kernel32.dll')
    koffi.struct('LEDGE_RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' })
    const getTop = user32.func('void *__stdcall GetTopWindow(void *hwnd)')
    const getNext = user32.func('void *__stdcall GetWindow(void *hwnd, uint32 cmd)')
    const isVisible = user32.func('bool __stdcall IsWindowVisible(void *hwnd)')
    const isWindow = user32.func('bool __stdcall IsWindow(void *hwnd)')
    const isIconic = user32.func('bool __stdcall IsIconic(void *hwnd)')
    const isZoomed = user32.func('bool __stdcall IsZoomed(void *hwnd)')
    const exStyle = user32.func('int32 __stdcall GetWindowLongW(void *hwnd, int index)')
    const titleLength = user32.func('int __stdcall GetWindowTextLengthW(void *hwnd)')
    const processOf = user32.func('uint32 __stdcall GetWindowThreadProcessId(void *hwnd, _Out_ uint32 *pid)')
    const frame = dwm.func('int32 __stdcall DwmGetWindowAttribute(void *hwnd, uint32 attribute, _Out_ LEDGE_RECT *value, uint32 size)')
    const cloaked = dwm.func('int32 __stdcall DwmGetWindowAttribute(void *hwnd, uint32 attribute, _Out_ int32 *value, uint32 size)')
    const ownPid = options.ownPid ?? (kernel.func('uint32 __stdcall GetCurrentProcessId()') as () => number)()
    const handles = new Map<number, unknown>()
    const key = (handle: unknown) => Number(koffi.address(handle as object))

    /** 앉을 수 있는 창이면 DIP 위치. */
    const usable = (handle: unknown, checkOwner: boolean): Rect | null => {
      if (!isVisible(handle) || isIconic(handle) || isZoomed(handle)) return null
      const state = [0]
      if (cloaked(handle, DWMWA_CLOAKED, state, 4) === 0 && state[0] !== 0) return null
      if (checkOwner) {
        const pid = [0]
        processOf(handle, pid)
        if (pid[0] === ownPid) return null
        const style = exStyle(handle, GWL_EXSTYLE)
        if (style & (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE)) return null
        if (!titleLength(handle)) return null
      }
      const box = { left: 0, top: 0, right: 0, bottom: 0 }
      if (frame(handle, DWMWA_EXTENDED_FRAME_BOUNDS, box, 16) !== 0) return null
      const rect = options.toDip({ x: box.left, y: box.top, width: box.right - box.left, height: box.bottom - box.top })
      return rect.width >= MIN_WIDTH && rect.height >= MIN_HEIGHT ? rect : null
    }

    return {
      list: () => {
        const found: LedgeWindow[] = []
        handles.clear()
        let handle = getTop(null)
        for (let guard = 0; handle && guard < 3000; guard += 1) {
          const rect = usable(handle, true)
          if (rect) {
            const id = key(handle)
            handles.set(id, handle)
            found.push({ id, rect })
          }
          handle = getNext(handle, GW_HWNDNEXT)
        }
        return found
      },
      rectOf: (id) => {
        const handle = handles.get(id)
        if (!handle || !isWindow(handle)) return null
        return usable(handle, false)
      },
    }
  } catch (error) {
    if (process.env.COMPANION_DEBUG_PROBE) console.error(error)
    return { list: () => [], rectOf: () => null }
  }
}
