import { describe, expect, it } from 'vitest'
import { moodKey, partsFor } from '../../src/renderer/character/parts'
import { fromAvatar, toAvatar } from '../../src/shared/avatar'
import { avatarMap } from '../../src/shared/pack-schema'

describe('아바타 문서의 말', () => {
  it('정해진 네 가지만 받는다', () => {
    for (const message of [
      { type: 'load', modelUrl: 'pack://pack/avatar/model/a.model3.json', avatarMap: null },
      { type: 'state', activity: 'shop', mood: 'neutral', together: 'idle', outfit: 'shop', props: ['book'] },
      { type: 'speech', speaking: true, listening: false, thinking: false, level: 0.4 },
      { type: 'resize', width: 300, height: 500 },
    ]) expect(toAvatar.safeParse(message).success).toBe(true)
    expect(toAvatar.safeParse({ type: 'eval', code: '1' }).success).toBe(false)
    expect(fromAvatar.safeParse({ type: 'load', ok: false }).success).toBe(true)
  })

  it('대화 글과 팩 밖의 주소는 넘길 수 없다', () => {
    expect(toAvatar.safeParse({ type: 'speech', speaking: true, listening: false, thinking: false,
      text: '오늘 뭐 했어?' }).success).toBe(false)
    expect(toAvatar.safeParse({ type: 'load', modelUrl: 'file:///C:/secret.json', avatarMap: null }).success).toBe(false)
  })
})

describe('옷과 감정', () => {
  const map = avatarMap.parse({ outfits: { shop: { parts: { Apron: 1 } } }, props: { book: { parts: { Book: 1 } } } })

  it('들지 않은 소품은 끈다', () => {
    expect(partsFor(map, 'shop', [])).toEqual({ Apron: 1, Book: 0 })
    expect(partsFor(map, null, ['book'])).toEqual({ Book: 1 })
  })

  it('약한 감정은 평소 표정', () => {
    expect(moodKey(undefined)).toBe('neutral')
    expect(moodKey({ joy: 0.1 })).toBe('neutral')
    expect(moodKey({ joy: 0.2, hurt: 0.6 })).toBe('hurt')
  })
})
