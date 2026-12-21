/** 오버레이 창의 자리. 창 전체가 작업 영역(작업 표시줄 제외) 안에 있게 한다. 좌표는 DIP. */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export const BASE_SIZE = { width: 420, height: 640 }
/** 창 높이에서 발 아래 여백의 비율(그림자 자리). renderer/overlay/stage.ts의 FOOT_PAD와 같다. */
export const FOOT_PAD = 0.03
/** 발은 창 아래에서 이만큼 위에 있다(DIP). */
export const footPad = (height: number): number => Math.round(height * FOOT_PAD)
export const MIN_SCALE = 0.6
export const MAX_SCALE = 1.4

export function clampScale(scale: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.round(scale * 20) / 20))
}

export function sizeFor(scale: number, area: Rect): { width: number; height: number } {
  return { width: Math.min(Math.round(BASE_SIZE.width * scale), area.width),
    height: Math.min(Math.round(BASE_SIZE.height * scale), area.height) }
}

const inside = (value: number, start: number, room: number) => Math.round(Math.min(Math.max(value, start), start + room))

/** 저장한 자리가 없거나 그 모니터가 사라졌으면 areas[0](주 모니터)의 오른쪽 아래. */
export function placeOverlay(saved: { x: number; y: number } | null, scale: number, areas: Rect[]): Rect {
  const primary = areas[0]!
  // 창이 가장 많이 걸친 모니터를 그 창의 모니터로 본다. 어느 것에도 걸치지 않으면(분리) 기본 자리.
  const overlap = (entry: Rect) => {
    const size = sizeFor(scale, entry)
    const width = Math.min(saved!.x + size.width, entry.x + entry.width) - Math.max(saved!.x, entry.x)
    const height = Math.min(saved!.y + size.height, entry.y + entry.height) - Math.max(saved!.y, entry.y)
    return Math.max(0, width) * Math.max(0, height)
  }
  const area = saved
    ? areas.filter((entry) => overlap(entry) > 0).sort((a, b) => overlap(b) - overlap(a))[0] : undefined
  const target = area || primary
  const size = sizeFor(scale, target)
  const pad = footPad(size.height)
  const x = saved && area ? saved.x : target.x + target.width - size.width - 24
  const y = saved && area ? saved.y : target.y + target.height - size.height + pad
  return { x: inside(x, target.x, target.width - size.width), y: inside(y, target.y, target.height - size.height + pad), ...size }
}

/**
 * 끌기: 커서가 있는 모니터 안으로 맞춘다. 모니터 사이는 커서를 따라 넘어간다.
 * overshoot(창 너비의 비율)만큼은 좌우 가장자리 밖으로 나가게 둔다: 구석에 숨길 때 끌어 넣는 움직임이다.
 */
export function dragOverlay(cursor: { x: number; y: number }, grab: { x: number; y: number }, scale: number, area: Rect,
  overshoot = 0): Rect {
  const size = sizeFor(scale, area)
  const slack = Math.round(size.width * overshoot)
  return { x: inside(cursor.x - grab.x, area.x - slack, area.width - size.width + 2 * slack),
    y: inside(cursor.y - grab.y, area.y, area.height - size.height + footPad(size.height)), ...size }
}

/** 끌기를 놓은 자리가 좌우 가장자리 밖으로 이만큼(창 너비의 비율) 넘어갔으면 구석에 숨긴다. */
export const DOCK_OVERSHOOT = 0.45
const DOCK_TRIGGER = 0.22

/** 놓은 창이 어느 쪽 가장자리로 넘어갔나(구석에 숨기기). */
export function dockSide(bounds: Rect, area: Rect): 'left' | 'right' | null {
  const width = bounds.width || 1
  if ((area.x - bounds.x) / width >= DOCK_TRIGGER) return 'left'
  if ((bounds.x + bounds.width - (area.x + area.width)) / width >= DOCK_TRIGGER) return 'right'
  return null
}

/**
 * 그 쪽 가장자리가 화면의 바깥 끝인가. 옆에 다른 모니터가 붙어 있으면 창이 그 모니터에 걸려 보이므로 숨을 수 없다.
 */
export function edgeFree(side: 'left' | 'right', area: Rect, areas: Rect[]): boolean {
  const edge = side === 'right' ? area.x + area.width : area.x
  return !areas.some((other) => other !== area
    && Math.abs((side === 'right' ? other.x : other.x + other.width) - edge) <= 2
    && other.y < area.y + area.height && other.y + other.height > area.y)
}

/** 구석에 숨은 자리. hidden은 머리카락 끝만, peek는 얼굴이 보이게 내민 자리. 세로는 지금 자리를 지킨다. */
export const DOCK_VISIBLE = { hidden: 0.22, peek: 0.62 } as const
export function dockBounds(side: 'left' | 'right', mode: 'hidden' | 'peek', bounds: Rect, area: Rect): Rect {
  const shown = Math.round(bounds.width * DOCK_VISIBLE[mode])
  const x = side === 'right' ? area.x + area.width - shown : area.x - (bounds.width - shown)
  return { ...bounds, x, y: inside(bounds.y, area.y, area.height - bounds.height + footPad(bounds.height)) }
}

/** 앉을 수 있는 창(앞쪽부터). */
export interface Ledge {
  id: number
  rect: Rect
}

/** 앉는 자리에서 발이 가장자리에서 이만큼(DIP) 떨어져 있어도 붙는다. */
export const SNAP = 40
/** 가장자리 양 끝에서 이만큼은 비워 둔다(캐릭터 중심이 이 안쪽에 있어야 한다). */
const EDGE_MARGIN = 28
/** 창 위쪽 머리 자리가 화면 위로 나가도 되는 비율. */
const HEAD_ROOM = 0.15

/** 이 창의 위 가장자리가 다른 창에 가리지 않고 보이는가. */
function exposed(point: { x: number; y: number }, index: number, ledges: Ledge[]): boolean {
  return !ledges.slice(0, index).some(({ rect }) => point.x >= rect.x && point.x < rect.x + rect.width
    && point.y >= rect.y && point.y < rect.y + rect.height)
}

/** 놓은 창의 발 아래에 앉을 가장자리가 있나. */
export function ledgeUnder(bounds: Rect, ledges: Ledge[], snap = SNAP): Ledge | null {
  const feet = bounds.y + bounds.height - footPad(bounds.height)
  const cx = bounds.x + bounds.width / 2
  for (const [index, ledge] of ledges.entries()) {
    const { rect } = ledge
    if (Math.abs(feet - rect.y) > snap) continue
    if (cx < rect.x + EDGE_MARGIN || cx > rect.x + rect.width - EDGE_MARGIN) continue
    if (exposed({ x: cx, y: rect.y + 1 }, index, ledges)) return ledge
  }
  return null
}

/** 메뉴로 앉힐 때: 앞 창 중 머리가 들어가는 첫 가장자리. */
export function frontLedge(size: { width: number; height: number }, ledges: Ledge[], area: Rect): Ledge | null {
  for (const [index, ledge] of ledges.entries()) {
    const { rect } = ledge
    if (rect.y - size.height + footPad(size.height) < area.y - size.height * HEAD_ROOM) continue
    if (rect.y > area.y + area.height - 80) continue
    if (rect.width < EDGE_MARGIN * 4) continue
    if (exposed({ x: rect.x + rect.width / 2, y: rect.y + 1 }, index, ledges)) return ledge
  }
  return null
}

/** 가장자리 위에 선 창의 자리. x는 가장자리 안쪽으로 맞춘다. */
export function perchedBounds(size: { width: number; height: number }, rect: Rect, offsetX: number): Rect {
  const low = rect.x + EDGE_MARGIN - size.width / 2
  const high = rect.x + rect.width - EDGE_MARGIN - size.width / 2
  return { x: Math.round(Math.min(Math.max(rect.x + offsetX, low), Math.max(low, high))), y: Math.round(rect.y - size.height + footPad(size.height)),
    width: size.width, height: size.height }
}

/** 땅(작업 영역 아래)에 선 자리. */
export function groundBounds(bounds: Rect, area: Rect): Rect {
  return { ...bounds, y: area.y + area.height - bounds.height + footPad(bounds.height) }
}

export const onGround = (bounds: Rect, area: Rect, tolerance = 6): boolean =>
  Math.abs(bounds.y + bounds.height - footPad(bounds.height) - (area.y + area.height)) <= tolerance
