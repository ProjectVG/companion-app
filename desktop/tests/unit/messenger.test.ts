import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { Presence } from '../../src/shared/engine-types'
import { dateLabel } from '../../src/renderer/app/chat/dateLabel'
import { presenceText, profilePhoto, statusText } from '../../src/renderer/app/profile'
import { ICONS } from '../../src/renderer/shared/ui/icons'

const renderer = fileURLToPath(new URL('../../src/renderer', import.meta.url))
const presence = (activity: string, label = '라벨', sky?: string): Presence => ({
  activity, label, place: null, outfit: null, busy: 0, awake: true, props: [], pose: null,
  weather: sky ? { sky, temp_c: 5 } : null,
})

describe('프로필과 상태 (M2)', () => {
  it('지금 옷의 얼굴, 없으면 집, 그것도 없으면 첫 번째, 팩에 없으면 null', () => {
    const faces = { shop: 'pack://a', home: 'pack://b' }
    expect(profilePhoto(faces, 'shop')).toBe('pack://a')
    expect(profilePhoto(faces, 'out')).toBe('pack://b')
    expect(profilePhoto({ shop: 'pack://a' }, 'out')).toBe('pack://a')
    expect(profilePhoto({}, 'home')).toBeNull()
    expect(profilePhoto(undefined, null)).toBeNull()
  })

  it('활동을 사람 말로, 모르는 활동은 엔진 라벨로, 날씨를 덧붙인다', () => {
    expect(statusText(presence('shop'))).toBe('가게에서 일하는 중')
    expect(statusText(presence('sleep'))).toBe('자는 중')
    expect(statusText(presence('new_thing', '새 활동'))).toBe('새 활동')
    expect(statusText(null)).toBe('')
    expect(presenceText(presence('shop', '', 'rain'))).toBe('가게에서 일하는 중 · 비')
  })
})

describe('날짜 구분선 (M3)', () => {
  const now = new Date(2026, 11, 21, 15)
  it('오늘·어제·올해·지난해', () => {
    expect(dateLabel(new Date(2026, 11, 21, 1).toISOString(), now)).toBe('오늘')
    expect(dateLabel(new Date(2026, 11, 20, 23).toISOString(), now)).toBe('어제')
    expect(dateLabel(new Date(2026, 10, 3, 9).toISOString(), now)).toMatch(/^11월 3일/)
    expect(dateLabel(new Date(2025, 10, 3, 9).toISOString(), now)).toMatch(/^2025년 11월 3일/)
  })
})

describe('아이콘', () => {
  it('모든 모양이 SVG 요소이고 비어 있지 않다', () => {
    for (const [name, inner] of Object.entries(ICONS)) expect(inner, name).toMatch(/^<(path|rect|circle|line|polyline)/)
  })
})

describe('화면 CSS', () => {
  const files: string[] = []
  const skip = join(renderer, 'app', 'visit')
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) walk(path)
      else if (name.endsWith('.css') && !path.startsWith(skip)) files.push(path)
    }
  }
  // 방문 장면·통화·오버레이는 자바스크립트가 정하는 변수를 쓰므로 메신저 쪽 화면만 본다.
  walk(join(renderer, 'app'))
  walk(join(renderer, 'shared', 'ui'))
  const tokens = readFileSync(join(renderer, 'shared', 'tokens.css'), 'utf8')

  it('쓰는 var(--토큰)이 모두 정의돼 있다(오타 방지)', () => {
    const defined = new Set([...tokens.matchAll(/(--[\w-]+)\s*:/g)].map((match) => match[1]))
    for (const file of files) {
      for (const [, name] of readFileSync(file, 'utf8').matchAll(/var\((--[\w-]+)/g)) {
        // 화면 안에서 직접 정의한 변수(예: 방문 장면)는 건너뛴다.
        const own = new RegExp(`${name}\\s*:`).test(readFileSync(file, 'utf8'))
        expect(defined.has(name!) || own, `${file}: ${name}`).toBe(true)
      }
    }
  })

  it('피드 CSS가 다른 화면과 겹치는 전역 이름(.caption)을 쓰지 않는다', () => {
    expect(readFileSync(join(renderer, 'app', 'feed', 'feed.css'), 'utf8')).not.toMatch(/\.caption\b/)
  })
})
