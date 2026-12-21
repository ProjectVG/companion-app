import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { bubbleTop, needsSide, scrollFor, sideRoom, textRoom, visibleHeight } from '../../src/renderer/overlay/bubble-layout'

describe('말풍선 배치', () => {
  it('글은 자르지 않는다: 줄임표(line-clamp)를 쓰지 않는다', () => {
    const css = readFileSync('src/renderer/overlay/overlay.css', 'utf8')
    expect(css).not.toMatch(/line-clamp/)
    expect(css).toMatch(/\.bubble p[^}]*height: min\(var\(--vh/)
  })

  it('머리 위 빈 자리가 클수록 글이 쓸 수 있는 높이가 크다', () => {
    expect(textRoom(300, 18, false)).toBeGreaterThan(textRoom(200, 18, false))
    expect(textRoom(300, 18, true)).toBe(textRoom(300, 18, false) - 22)
    expect(textRoom(10, 18, false)).toBe(0)
    expect(sideRoom(18, 600, false)).toBe(562)
  })

  it('보이는 높이는 나온 글까지: 다 나오면 전체, 일부면 그 줄의 아래까지', () => {
    expect(visibleHeight(120, null, 27)).toBe(120)
    // 첫 조각이 둘째 줄(글자 상자 아래 46, 높이 20)에 있으면 줄 상자 아래(49.5)까지
    expect(visibleHeight(120, { bottom: 46, height: 20 }, 27)).toBeCloseTo(49.5)
    expect(visibleHeight(60, { bottom: 80, height: 20 }, 27)).toBe(60)
  })

  it('최대 높이를 넘으면 넘은 만큼 위로 밀어 올린다', () => {
    expect(scrollFor(90, 120)).toBe(0)
    expect(scrollFor(200, 120)).toBe(80)
  })

  it('말풍선 아래(꼬리 끝)가 머리 위에 닿고, 작업 영역 위로는 나가지 않는다', () => {
    // 높이 54짜리 말풍선: 머리 위 200 → 위쪽 y 147
    expect(bubbleTop(200, 54, 18)).toBe(147)
    expect(bubbleTop(200, 400, 18)).toBe(18)
  })

  it('머리 위에 두 줄도 안 들어가면 옆으로 간다', () => {
    expect(needsSide(40, 27)).toBe(true)
    expect(needsSide(60, 27)).toBe(false)
  })
})
