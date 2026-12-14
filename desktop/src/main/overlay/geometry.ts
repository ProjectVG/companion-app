/** 오버레이 창의 자리. 창 전체가 작업 영역(작업 표시줄 제외) 안에 있게 한다. 좌표는 DIP. */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export const BASE_SIZE = { width: 420, height: 640 }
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
  const x = saved && area ? saved.x : target.x + target.width - size.width - 24
  const y = saved && area ? saved.y : target.y + target.height - size.height
  return { x: inside(x, target.x, target.width - size.width), y: inside(y, target.y, target.height - size.height), ...size }
}

/** 끌기: 커서가 있는 모니터 안으로 맞춘다. 모니터 사이는 커서를 따라 넘어간다. */
export function dragOverlay(cursor: { x: number; y: number }, grab: { x: number; y: number }, scale: number, area: Rect): Rect {
  const size = sizeFor(scale, area)
  return { x: inside(cursor.x - grab.x, area.x, area.width - size.width),
    y: inside(cursor.y - grab.y, area.y, area.height - size.height), ...size }
}
