import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { Speaker, type Bubble } from '../../src/renderer/overlay/speaker'
import { bubbleTop, scrollFor, sideRoom, textRoom, visibleHeight, placeBubble, maxHeightFor } from '../../src/renderer/overlay/bubble-layout'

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

  it('머리 위에 글이 다 들어가면 위에 둔다', () => {
    expect(placeBubble({ needAbove: 80, room: 100, wasSide: false, side: { dir: 'r', width: 200, need: 60, room: 500 } })).toBe('above')
  })

  it('위가 모자라면 캐릭터 옆(넓은 쪽)에 둔다', () => {
    expect(placeBubble({ needAbove: 150, room: 80, wasSide: false, side: { dir: 'l', width: 260, need: 90, room: 500 } })).toBe('l')
    expect(placeBubble({ needAbove: 150, room: 80, wasSide: false, side: { dir: 'r', width: 230, need: 200, room: 500 } })).toBe('r')
  })

  it('옆에도 자리가 없을 때만 위에서 밀려 올라간다', () => {
    // 폭이 모자람(220px 미만은 세로 띠)
    expect(placeBubble({ needAbove: 150, room: 80, wasSide: false, side: { dir: 'r', width: 200, need: 60, room: 500 } })).toBe('above')
    // 높이가 모자람
    expect(placeBubble({ needAbove: 150, room: 80, wasSide: false, side: { dir: 'r', width: 260, need: 600, room: 500 } })).toBe('above')
    expect(placeBubble({ needAbove: 150, room: 80, wasSide: false, side: null })).toBe('above')
  })

  it('최대 높이는 자리에 따라 하나로 정해진다(위: 빈 자리, 최소 두 줄 / 옆: 작업 영역 높이)', () => {
    expect(maxHeightFor('above', 100, 580, 27)).toBe(100)
    expect(maxHeightFor('above', 10, 580, 27)).toBe(54)
    expect(maxHeightFor('r', 100, 580, 27)).toBe(580)
    expect(maxHeightFor('l', 100, 580, 27)).toBe(580)
  })

  it('옆에서 위로 돌아올 때는 여유를 더 둔다(경계에서 흔들리지 않는다)', () => {
    const side = { dir: 'r' as const, width: 260, need: 60, room: 500 }
    expect(placeBubble({ needAbove: 95, room: 100, wasSide: false, side })).toBe('above')
    expect(placeBubble({ needAbove: 95, room: 100, wasSide: true, side })).toBe('r')
    expect(placeBubble({ needAbove: 80, room: 100, wasSide: true, side })).toBe('above')
  })
})

describe('긴 글의 말풍선', () => {
  it('120자를 넘는 글은 나눠 소리 내고, 합성이 늦어도 글이 먼저 뜬다', async () => {
    const spoken: string[] = []
    const shown: (Bubble | null)[] = []
    const speaker = new Speaker({ voiceReady: () => true, wait: () => Promise.resolve(), stopSound: () => {}, show: (b) => shown.push(b),
      sound: (text) => { spoken.push(text); return new Promise(() => {}) } })
    speaker.say('a', '가나다라 '.repeat(60))
    await new Promise((done) => setTimeout(done, 20))
    expect(spoken.length).toBeGreaterThan(0)
    expect(spoken.every((text) => text.length <= 120)).toBe(true)
    expect(shown.some((b) => b && b.text.length > 0)).toBe(true)
  })
})
