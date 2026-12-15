import { describe, expect, it } from 'vitest'
import { Closing } from '../../src/renderer/call/closing'

const MIN = 60_000

describe('밤 늦은 통화 마무리', () => {
  it('늦은 시간에 3분이 지나 조용하면 묻고, 답이 없으면 끊는다', () => {
    const closing = new Closing()
    expect(closing.tick(0, 2 * MIN, true, true)).toBeNull()
    expect(closing.tick(0, 4 * MIN, false, true)).toBeNull()
    expect(closing.tick(0, 4 * MIN, true, false)).toBeNull()
    expect(closing.tick(0, 4 * MIN, true, true)).toBe('ask')
    // 묻는 말이 들리는 동안은 시간을 세지 않는다.
    expect(closing.tick(5_000, 4 * MIN, true, false)).toBeNull()
    expect(closing.tick(16_000, 4 * MIN, true, true)).toBeNull()
    expect(closing.tick(17_001, 4 * MIN, true, true)).toBe('bye')
    expect(closing.tick(60_000, 5 * MIN, true, true)).toBeNull()
  })

  it('그러자고 하면 끊고, 다른 말을 하면 이어 가다가 나중에 다시 묻는다', () => {
    const yes = new Closing()
    yes.tick(0, 4 * MIN, true, true)
    expect(yes.heard('응, 잘 자', 4 * MIN)).toBe('bye')

    const more = new Closing()
    more.tick(0, 4 * MIN, true, true)
    expect(more.heard('어 근데 오늘 말이야', 4 * MIN)).toBe('pass')
    expect(more.tick(MIN, 6 * MIN, true, true)).toBeNull()
    expect(more.tick(MIN, 14 * MIN, true, true)).toBe('ask')
  })

  it('묻지 않았으면 "응"은 그냥 대화다', () => {
    expect(new Closing().heard('응', MIN)).toBe('pass')
  })
})
