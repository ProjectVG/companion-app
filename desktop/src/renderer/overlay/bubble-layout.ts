/** 말풍선 배치 계산(DOM과 무관). 서하의 말은 자르지 않는다: 모자라면 줄이 늘고, 최대 높이를 넘으면 앞부분이 위로 밀려 올라간다. */

const PADDING_Y = 20 // 위아래 안쪽 여백 합
const LINK_ROW = 22 // '앱에서 보기' 줄
const TAIL = 9

/** 머리 위에 놓을 때 글이 차지할 수 있는 최대 높이. 머리 위 빈 자리에서 꼬리와 여백, 링크 줄을 뺀 값. */
export function textRoom(headTop: number, topLimit: number, hasLink: boolean): number {
  return Math.max(0, headTop + TAIL + 1 - topLimit - TAIL - PADDING_Y - (hasLink ? LINK_ROW : 0))
}

/** 옆에 놓을 때의 최대 높이: 작업 영역의 위아래 한도 사이. */
export function sideRoom(topLimit: number, bottomLimit: number, hasLink: boolean): number {
  return Math.max(0, bottomLimit - topLimit - PADDING_Y - (hasLink ? LINK_ROW : 0))
}

/** 보이는 글 높이. 아직 안 나온 글의 첫 조각 위치(restTop)에서 그 줄의 아래까지. 다 나왔으면 전체 높이. */
export function visibleHeight(total: number, rest: { bottom: number; height: number } | null, lineHeight: number): number {
  if (!rest) return total
  // 글자 상자의 아래에 줄 간격의 반을 더해 줄 상자의 아래로 만든다.
  return Math.min(total, rest.bottom + Math.max(0, (lineHeight - rest.height) / 2))
}

/** 보이는 높이가 최대 높이를 넘으면 그만큼 위로 밀어 올린다(최근 줄이 보인다). */
export function scrollFor(visible: number, max: number): number {
  return Math.max(0, visible - max)
}

/** 위에 놓을 때 말풍선 위쪽 y: 아래(꼬리 끝)를 머리 위에 맞추되 작업 영역 위로 나가지 않는다. */
export function bubbleTop(headTop: number, height: number, topLimit: number): number {
  return Math.max(topLimit, headTop + 1 - height)
}

/** 위가 너무 좁아(글이 두 줄도 안 들어감) 옆으로 가야 하는지. */
export function needsSide(room: number, lineHeight: number): boolean {
  return room < lineHeight * 2
}
