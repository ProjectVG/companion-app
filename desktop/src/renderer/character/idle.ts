/**
 * 대기 동작을 고르는 규칙(quality-bar.md O2). 같은 간격으로 되풀이되지 않게
 * ① 간격은 감마 분포(평균이 시간대·기분으로 바뀜), ② 무엇을 할지는 시간대·기분·일과의 가중치로, ③ 직전에 한 것은 낮춰서 고른다.
 * 순수 함수라 시드를 주입해 시험한다.
 */
import { gamma4, type Rng } from './rng'

export type IdleKind = 'stretch' | 'yawn' | 'look_left' | 'look_right' | 'look_down' | 'look_up' | 'sigh' | 'hum' | 'nod_off'

export interface IdleContext {
  /** 0~23 */
  hour: number
  /** L3 일과의 활동(presence.activity) */
  activity: string
  /** 감정 키(neutral·joy·hurt·dismay·sleepy…) */
  mood: string
  /** 0..1 지금 졸린 정도 */
  sleepy: number
  /** 사용자와 마지막으로 닿은 뒤 지난 분 */
  quietMinutes: number
  /** 창 가장자리에 앉아 있다 */
  perched: boolean
  /** 최근에 한 것(최신이 뒤) */
  recent: readonly IdleKind[]
}

const KINDS: readonly IdleKind[] = ['stretch', 'yawn', 'look_left', 'look_right', 'look_down', 'look_up', 'sigh', 'hum', 'nod_off']

const between = (hour: number, from: number, to: number) => from <= to ? hour >= from && hour < to : hour >= from || hour < to

/** 하루의 때: 새벽(0~5)·아침(5~11)·낮(11~17)·저녁(17~22)·밤(22~24). */
export function dayPart(hour: number): 'dawn' | 'morning' | 'day' | 'evening' | 'night' {
  if (between(hour, 0, 5)) return 'dawn'
  if (between(hour, 5, 11)) return 'morning'
  if (between(hour, 11, 17)) return 'day'
  if (between(hour, 17, 22)) return 'evening'
  return 'night'
}

export function idleWeights(ctx: IdleContext): Record<IdleKind, number> {
  const part = dayPart(ctx.hour)
  const late = part === 'dawn' || part === 'night'
  const w: Record<IdleKind, number> = {
    // 기지개: 아침과 오래 가만히 앉아 있은 뒤. 한밤에는 드물다.
    stretch: part === 'morning' ? 3 : part === 'day' ? 1.4 : part === 'evening' ? 1.2 : 0.4,
    // 하품: 밤과 새벽, 졸릴 때.
    yawn: late ? 3.5 : part === 'morning' ? 1.2 : 0.5,
    look_left: 2, look_right: 2, look_down: 1.2, look_up: 1,
    sigh: 0.6,
    hum: 0.3,
    nod_off: 0,
  }
  w.stretch *= 1 + Math.min(2, ctx.quietMinutes / 20)
  w.yawn *= 1 + ctx.sleepy * 3
  if (ctx.sleepy > 0.55) w.nod_off = 2.5 * ctx.sleepy
  // 기분
  if (ctx.mood === 'joy') { w.hum += 2.4; w.sigh *= 0.2; w.look_up += 0.8; w.yawn *= 0.6 }
  else if (ctx.mood === 'hurt') { w.sigh += 2.2; w.look_down += 2.4; w.hum = 0; w.stretch *= 0.5 }
  else if (ctx.mood === 'dismay') { w.look_left += 1.2; w.look_right += 1.2; w.look_down += 0.8; w.hum = 0 }
  // 일과: 책·장부 일은 시선을 아래로, 쉬는 날은 느긋하게.
  if (ctx.activity === 'shop' || ctx.activity === 'closing') w.look_down += 1.2
  if (ctx.activity === 'day_off') { w.stretch += 0.8; w.hum += 0.6 }
  if (ctx.activity === 'morning') { w.yawn += 1.2; w.stretch += 1 }
  if (ctx.activity === 'sleep') { w.nod_off += 2; w.yawn += 2 }
  // 창 가장자리에 앉으면 발아래를 내려다보고 기지개는 줄인다.
  if (ctx.perched) { w.look_down += 1.6; w.stretch *= 0.5 }
  // 직전 것은 크게 낮추고, 최근 세 번 안의 것은 조금 낮춘다.
  const last = ctx.recent.at(-1)
  for (const kind of KINDS) {
    if (kind === last) w[kind] *= 0.1
    else if (ctx.recent.slice(-3).includes(kind)) w[kind] *= 0.6
  }
  return w
}

export function pickIdle(rng: Rng, ctx: IdleContext): IdleKind {
  const w = idleWeights(ctx)
  const total = KINDS.reduce((sum, kind) => sum + w[kind], 0)
  let at = rng() * total
  for (const kind of KINDS) {
    at -= w[kind]
    if (at <= 0) return kind
  }
  return 'look_left'
}

/** 다음 대기 동작까지(초). 평균은 졸리거나 기분이 가라앉으면 길고, 기쁘면 짧다. 감마라 가끔 아주 길다. */
export function idleDelay(rng: Rng, ctx: IdleContext): number {
  let mean = 34
  if (ctx.mood === 'joy') mean = 26
  else if (ctx.mood === 'hurt') mean = 44
  mean *= 1 - 0.3 * ctx.sleepy
  return Math.min(150, Math.max(9, gamma4(rng, mean)))
}
