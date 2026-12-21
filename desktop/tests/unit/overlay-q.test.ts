/** 같이 있기 품질(O1~O8)의 순수 로직: 앉을 자리·구석·대기 동작 고르기·감정 효과·글자 나오기. */
import { describe, expect, it } from 'vitest'
import { dockBounds, dockSide, edgeFree, footPad, frontLedge, ledgeUnder, perchedBounds, SNAP, type Ledge, type Rect } from '../../src/main/overlay/geometry'
import { Director, type DirectorInput, type EffectKind } from '../../src/renderer/character/director'
import { dayPart, idleDelay, idleWeights, pickIdle, type IdleContext } from '../../src/renderer/character/idle'
import { visibleChars, type Bubble } from '../../src/renderer/overlay/speaker'

const AREA: Rect = { x: 0, y: 0, width: 1920, height: 1040 }
const SIZE = { width: 420, height: 640 }
const WINDOW: Ledge = { id: 1, rect: { x: 500, y: 600, width: 600, height: 400 } }

describe('창 가장자리에 앉기', () => {
  it('발이 윗변에서 SNAP 안이면 앉고, 멀면 앉지 않는다', () => {
    const feetAt = (feet: number): Rect => ({ x: 600, y: feet - SIZE.height + footPad(SIZE.height), ...SIZE })
    expect(ledgeUnder(feetAt(WINDOW.rect.y - 10), [WINDOW])?.id).toBe(1)
    expect(ledgeUnder(feetAt(WINDOW.rect.y + SNAP - 1), [WINDOW])?.id).toBe(1)
    expect(ledgeUnder(feetAt(WINDOW.rect.y - SNAP - 5), [WINDOW])).toBeNull()
  })

  it('캐릭터 가운데가 창의 양 끝을 벗어나면 앉지 않는다', () => {
    const at = (cx: number): Rect => ({ x: cx - SIZE.width / 2, y: WINDOW.rect.y - SIZE.height + footPad(SIZE.height), ...SIZE })
    expect(ledgeUnder(at(WINDOW.rect.x + 5), [WINDOW])).toBeNull()
    expect(ledgeUnder(at(WINDOW.rect.x + WINDOW.rect.width + 5), [WINDOW])).toBeNull()
    expect(ledgeUnder(at(WINDOW.rect.x + 300), [WINDOW])?.id).toBe(1)
  })

  it('다른 창에 가려진 윗변에는 앉지 않는다', () => {
    const cover: Ledge = { id: 2, rect: { x: 400, y: 500, width: 800, height: 300 } }
    const body: Rect = { x: 600, y: WINDOW.rect.y - SIZE.height + footPad(SIZE.height), ...SIZE }
    expect(ledgeUnder(body, [cover, WINDOW])).toBeNull()
    expect(ledgeUnder(body, [WINDOW, cover])?.id).toBe(1)
  })

  it('앉은 자리는 발끝이 창 윗변에 닿는 높이이고 x는 창 안쪽으로 맞춘다', () => {
    const placed = perchedBounds(SIZE, WINDOW.rect, 200)
    expect(placed.y + placed.height - footPad(placed.height)).toBe(WINDOW.rect.y)
    expect(placed.x).toBe(WINDOW.rect.x + 200)
    // 창이 오른쪽으로 옮겨 가면 같은 상대 위치를 지킨다
    const moved = perchedBounds(SIZE, { ...WINDOW.rect, x: 900, y: 650 }, 200)
    expect(moved).toMatchObject({ x: 1100, y: 650 - SIZE.height + footPad(SIZE.height) })
    // 창이 좁아져도 캐릭터 가운데는 창 안에 있다
    const narrow = perchedBounds(SIZE, { x: 500, y: 600, width: 200, height: 300 }, 400)
    expect(narrow.x + SIZE.width / 2).toBeLessThanOrEqual(500 + 200)
  })

  it('메뉴로 앉힐 때는 머리가 화면 안에 들어가는 앞쪽 창을 고른다', () => {
    const tooHigh: Ledge = { id: 3, rect: { x: 100, y: 120, width: 600, height: 300 } }
    expect(frontLedge(SIZE, [tooHigh, WINDOW], AREA)?.id).toBe(1)
    expect(frontLedge(SIZE, [tooHigh], AREA)).toBeNull()
  })
})

describe('구석에 숨기기', () => {
  it('창이 가장자리 밖으로 22% 넘어가면 그쪽 구석이다', () => {
    expect(dockSide({ x: -100, y: 300, ...SIZE }, AREA)).toBe('left')
    expect(dockSide({ x: AREA.width - SIZE.width + 100, y: 300, ...SIZE }, AREA)).toBe('right')
    expect(dockSide({ x: -50, y: 300, ...SIZE }, AREA)).toBeNull()
  })

  it('옆에 다른 모니터가 붙은 변은 숨는 자리가 아니다', () => {
    const second: Rect = { x: 1920, y: 0, width: 1080, height: 1872 }
    expect(edgeFree('right', AREA, [AREA, second])).toBe(false)
    expect(edgeFree('left', AREA, [AREA, second])).toBe(true)
    expect(edgeFree('right', second, [AREA, second])).toBe(true)
  })

  it('숨은 자리는 머리카락 끝만, 내민 자리는 얼굴까지 보이고 세로는 지킨다', () => {
    const body: Rect = { x: 1700, y: 300, ...SIZE }
    const hidden = dockBounds('right', 'hidden', body, AREA)
    const peek = dockBounds('right', 'peek', body, AREA)
    expect(AREA.x + AREA.width - hidden.x).toBeCloseTo(SIZE.width * 0.22, -1)
    expect(AREA.x + AREA.width - peek.x).toBeCloseTo(SIZE.width * 0.62, -1)
    expect(hidden.y).toBe(300)
    expect(dockBounds('left', 'hidden', body, AREA).x + SIZE.width).toBeCloseTo(SIZE.width * 0.22, -1)
  })
})

const base: IdleContext = { hour: 14, activity: 'day_off', mood: 'neutral', sleepy: 0, quietMinutes: 0, perched: false, recent: [] }
/** mulberry32: 시드가 달라도 고르게 퍼지는 시험용 난수. */
const seeded = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

describe('대기 동작 고르기(O2)', () => {
  it('하루의 때를 나눈다', () => {
    expect([2, 8, 13, 19, 23].map(dayPart)).toEqual(['dawn', 'morning', 'day', 'evening', 'night'])
  })

  it('밤에는 하품이, 아침에는 기지개가 낮보다 잘 나온다', () => {
    expect(idleWeights({ ...base, hour: 23 }).yawn).toBeGreaterThan(idleWeights(base).yawn * 3)
    expect(idleWeights({ ...base, hour: 8 }).stretch).toBeGreaterThan(idleWeights(base).stretch)
    expect(idleWeights({ ...base, hour: 14 }).nod_off).toBe(0)
    expect(idleWeights({ ...base, hour: 1, sleepy: 0.85 }).nod_off).toBeGreaterThan(1)
  })

  it('기분에 따라 다르다: 기쁘면 흥얼거리고 상처받으면 한숨·내려다보기', () => {
    expect(idleWeights({ ...base, mood: 'joy' }).hum).toBeGreaterThan(idleWeights(base).hum * 3)
    const hurt = idleWeights({ ...base, mood: 'hurt' })
    expect(hurt.hum).toBeLessThan(idleWeights(base).hum)
    expect(hurt.sigh).toBeGreaterThan(idleWeights(base).sigh * 3)
  })

  it('직전에 한 것은 거의 다시 고르지 않는다', () => {
    const picks = Array.from({ length: 400 }, (_, index) => pickIdle(seeded(index + 1), { ...base, recent: ['look_left'] }))
    expect(picks.filter((kind) => kind === 'look_left').length).toBeLessThan(picks.filter((kind) => kind === 'look_right').length / 4)
  })

  it('간격은 같지 않고(분산이 있다) 졸리면 길고 기쁘면 짧다', () => {
    const delays = (ctx: IdleContext) => Array.from({ length: 300 }, (_, index) => idleDelay(seeded(index + 7), ctx))
    const mean = (list: number[]) => list.reduce((sum, value) => sum + value, 0) / list.length
    const neutral = delays(base)
    expect(new Set(neutral.map((value) => Math.round(value))).size).toBeGreaterThan(15)
    expect(Math.min(...neutral)).toBeGreaterThanOrEqual(9)
    expect(Math.max(...neutral)).toBeLessThanOrEqual(150)
    expect(mean(delays({ ...base, mood: 'joy' }))).toBeLessThan(mean(neutral))
    expect(mean(delays({ ...base, mood: 'hurt' }))).toBeGreaterThan(mean(neutral))
  })
})

const quiet: DirectorInput = { activity: 'day_off', mood: 'neutral', together: 'idle', listening: false, thinking: false, speaking: false,
  mouth: 0, pointer: null, hour: 14 }

function run(director: Director, seconds: number, input: Partial<DirectorInput> = {}) {
  let params = {} as ReturnType<Director['update']>
  for (let t = 0; t < seconds; t += 1 / 30) params = director.update(1 / 30, { ...quiet, ...input })
  return params
}

describe('감정 효과 층(O8)', () => {
  const collect = () => {
    const seen: EffectKind[] = []
    return { seen, director: new Director({ rng: seeded(5), onEffect: (kind) => seen.push(kind) }) }
  }

  it('기분이 바뀌는 순간 한 번 나오고 이어지는 동안은 가끔만 나온다', () => {
    const { seen, director } = collect()
    run(director, 3)
    expect(seen).toEqual([])
    run(director, 2, { mood: 'joy' })
    expect(seen).toEqual(['joy'])
    run(director, 20, { mood: 'joy' })
    expect(seen.filter((kind) => kind === 'joy').length).toBeGreaterThanOrEqual(2)
    expect(seen.filter((kind) => kind === 'joy').length).toBeLessThanOrEqual(3)
  })

  it('미안함은 땀방울, 졸림은 zzz, 놀람은 느낌표를 낸다', () => {
    const sorry = collect()
    run(sorry.director, 2, { mood: 'dismay' })
    expect(sorry.seen).toContain('sorry')
    const sleepy = collect()
    run(sleepy.director, 8, { mood: 'sleepy' })
    expect(sleepy.seen.filter((kind) => kind === 'sleepy').length).toBeGreaterThanOrEqual(1)
    const startle = collect()
    run(startle.director, 1)
    startle.director.react('startle', 0)
    expect(startle.seen).toEqual(['surprise'])
  })

  it('앉은 창이 사라져 떨어지면 놀란다', () => {
    const { seen, director } = collect()
    run(director, 1, { perch: 'window' })
    run(director, 1, { perch: 'falling' })
    expect(seen).toContain('surprise')
  })

  it('낮에 가만히 있으면 효과가 없다', () => {
    const { seen, director } = collect()
    run(director, 60)
    expect(seen).toEqual([])
  })

  it('고개 기울기와 몸 흔들림은 표정 사이에서 눈에 띄게 다르다(기쁨과 미안함)', () => {
    const joy = run(new Director({ rng: seeded(1) }), 4, { mood: 'joy' })
    const sorry = run(new Director({ rng: seeded(1) }), 4, { mood: 'dismay' })
    expect(joy.head_z! - sorry.head_z!).toBeGreaterThan(14)
    expect(joy.mouth_form! - sorry.mouth_form!).toBeGreaterThan(1.2)
    expect(joy.eye_l!).toBeLessThan(0.8)
  })
})

describe('글이 목소리에 맞춰 나온다(O7)', () => {
  const bubble = (reveal: Bubble['reveal']): Bubble => ({ text: '안녕하세요 오늘도 오셨네요', reveal } as Bubble)
  it('시작 전에는 base 글자, 이후에는 초당 cps만큼 늘고 끝에서 멈춘다', () => {
    const shown = bubble({ base: 2, at: 1000, cps: 10 })
    expect(visibleChars(shown, 1000)).toBe(2)
    expect(visibleChars(shown, 1500)).toBe(7)
    expect(visibleChars(shown, 99_000)).toBe(shown.text.length)
    expect(visibleChars(bubble(null), 0)).toBe(shown.text.length)
  })
})
