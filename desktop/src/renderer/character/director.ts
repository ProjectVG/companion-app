/**
 * 층 합성 연출(character-direction.md 2~5절): idle·blink·activity·emotion·attention·speech·reaction.
 * 프레임마다 update(dt)가 표준 파라미터 값 한 벌을 돌려준다. 렌더러를 몰라 시험할 수 있다.
 */
import type { AvatarMap } from '../../shared/pack-schema'
import type { Params } from './contract'
import { between, gamma4, pickOther, type Rng } from './rng'
import { Spring } from './spring'

export interface DirectorInput {
  /** 일과의 활동(presence.activity) */
  activity: string
  /** 감정 키 */
  mood: string
  together: 'idle' | 'focus' | 'rest'
  /** 사용자가 입력칸을 쓰는 중 */
  listening: boolean
  thinking: boolean
  speaking: boolean
  /** 0..1 입 벌림. 소리의 크기 또는 글자 흐름. */
  mouth: number
  /** 캐릭터 기준 마우스 방향(-1..1). 없으면 null */
  pointer: { x: number; y: number } | null
}

/** 활동 자세와 깜빡임 평균(초). 3절 표. */
const POSES: Record<string, { params: Params; blink: number }> = {
  morning: { params: { eye_l: 0.7, eye_r: 0.7, head_y: -6, gaze_y: -0.2 }, blink: 3.5 },
  open_shop: { params: { head_z: 3, gaze_x: 0.3, body_x: 3 }, blink: 4 },
  closing: { params: { head_z: -3, gaze_x: -0.3, head_y: -6, gaze_y: -0.4 }, blink: 4 },
  shop: { params: { head_y: -10, gaze_y: -0.5 }, blink: 6 },
  lunch: { params: {}, blink: 4 },
  evening: { params: { head_z: 4, body_x: -3 }, blink: 4 },
  sleep: { params: { eye_l: 0.25, eye_r: 0.25, head_y: -14, head_z: 6, gaze_y: -0.4 }, blink: 3 },
  day_off: { params: {}, blink: 4 },
}
const READING = { params: { head_y: -10, gaze_y: -0.5 }, blink: 6 }
const RESTING = { params: { head_z: 5, eye_smile_l: 0.3, eye_smile_r: 0.3 }, blink: 4 }

/** 팩에 표정이 없을 때 쓰는 값. */
const EXPRESSIONS: Record<string, Params> = {
  neutral: {},
  smile: { eye_smile_l: 0.6, eye_smile_r: 0.6, mouth_form: 0.4, cheek: 0.2 },
  sad: { brow_l_y: -0.5, brow_r_y: -0.5, mouth_form: -0.4, gaze_y: -0.3 },
  troubled: { brow_l_y: -0.3, brow_r_y: -0.3, mouth_form: -0.2, gaze_x: 0.3 },
  think: { brow_l_y: 0.3, gaze_y: 0.6, gaze_x: -0.4, head_z: 3 },
}
const MOODS: Record<string, string> = { joy: 'smile', hurt: 'sad', dismay: 'troubled' }

/** 두 시간 넘게 아무 일이 없으면 책에 빠지거나 존다(screens.md 6절). */
export const DOZE_AFTER_S = 2 * 60 * 60
/** 대화가 이만큼 끊기면 활동 자세로 돌아간다. */
const TALK_POSE_S = 60
const BIG_MOVES = ['stretch', 'yawn']
const BIG_WINDOW_S = 30 * 60

interface Reaction {
  name: string
  length: number
  at(progress: number): Params
}

const bump = (p: number) => Math.sin(Math.PI * p)
const REACTIONS: Record<string, Reaction[]> = {
  head: [
    { name: 'head_tilt', length: 1.2, at: (p) => ({ head_z: 10 * bump(p), eye_smile_l: bump(p), eye_smile_r: bump(p) }) },
    { name: 'head_surprise', length: 0.9, at: (p) => ({ head_y: 8 * bump(p), brow_l_y: bump(p), brow_r_y: bump(p) }) },
  ],
  body: [
    { name: 'body_sway', length: 1.0, at: (p) => ({ body_x: 8 * Math.sin(2 * Math.PI * p), head_x: -6 * bump(p) }) },
    { name: 'body_look', length: 1.1, at: (p) => ({ head_y: -10 * bump(p), gaze_y: -bump(p), brow_l_y: 0.6 * bump(p), brow_r_y: 0.6 * bump(p) }) },
  ],
  wave: [{ name: 'wave', length: 1.4, at: (p) => ({ head_z: 8 * Math.sin(3 * Math.PI * p), body_x: 6 * bump(p),
    eye_smile_l: bump(p), eye_smile_r: bump(p), mouth_form: bump(p) }) }],
  nod: [{ name: 'nod', length: 0.6, at: (p) => ({ head_y: -8 * bump(p) }) }],
  stretch: [{ name: 'stretch', length: 2.4, at: (p) => ({ head_y: 14 * bump(p), body_x: 4 * Math.sin(Math.PI * p * 2),
    eye_l: 1 - 0.9 * bump(p), eye_r: 1 - 0.9 * bump(p), mouth_open: 0.5 * bump(p) }) }],
}

export class Director {
  private t = 0
  private nextBlink: number
  private blinkStart = -1
  private doubleBlink = false
  private breathPhase = 0
  private lastTalk = -Infinity
  private lastInteraction = 0
  private wasSpeaking = false
  private reactions: { reaction: Reaction; start: number }[] = []
  private lastReaction: Record<string, Reaction | undefined> = {}
  private big: number[] = []
  private saccade = { x: 0, y: 0, until: 0 }
  private readonly springs = new Map<string, Spring>()
  private readonly head = { x: new Spring(0, 0.45), y: new Spring(0, 0.45) }

  constructor(private readonly options: { rng?: Rng; map?: AvatarMap } = {}) {
    this.nextBlink = 1 + this.rng() * 2
  }

  private rng(): number {
    return (this.options.rng ?? Math.random)()
  }

  /** 말 걸기·누르기처럼 사용자가 건드린 순간. */
  touch(): void {
    this.lastInteraction = this.t
    this.lastTalk = this.t
  }

  /** kind: head·body(누르기), wave, nod, stretch. 시작하면 고른 변형의 이름. */
  react(kind: string, delay = 0.18): string | null {
    const options = REACTIONS[kind]
    if (!options) return null
    if (BIG_MOVES.includes(kind)) {
      this.big = this.big.filter((at) => this.t - at < BIG_WINDOW_S)
      if (this.big.length >= 2) return null
      this.big.push(this.t)
    }
    const reaction = pickOther(this.rng.bind(this), options, this.lastReaction[kind])
    this.lastReaction[kind] = reaction
    this.reactions.push({ reaction, start: this.t + delay })
    return reaction.name
  }

  update(dt: number, input: DirectorInput): Params {
    this.t += dt
    const t = this.t
    const talking = input.listening || input.thinking || input.speaking
    if (talking) {
      this.lastTalk = t
      this.lastInteraction = t
    }
    if (this.wasSpeaking && !input.speaking) this.react('nod', 0.1)
    this.wasSpeaking = input.speaking

    // 활동 자세. 대화 중에는 풀고, 끊기면 0.5초에 걸쳐 돌아간다.
    const dozing = !talking && t - this.lastInteraction > DOZE_AFTER_S
    const pose = input.together === 'focus' || dozing ? READING
      : input.together === 'rest' ? RESTING : POSES[input.activity] ?? POSES.day_off!
    const conversing = talking || (t - this.lastTalk < TALK_POSE_S && input.together !== 'focus')

    const target: Params = conversing ? {} : { ...pose.params }

    const name = this.options.map?.mood_map[input.mood] ?? MOODS[input.mood] ?? 'neutral'
    const custom = this.options.map?.expressions[input.thinking ? 'think' : name]
    const expression = custom && !('file' in custom) ? custom as Params : EXPRESSIONS[input.thinking ? 'think' : name] ?? {}
    Object.assign(target, expression)

    // 시선: 입력칸(아래)·정면·마우스. 가끔 아주 조금 튄다.
    if (t > this.saccade.until) {
      this.saccade = { x: between(this.rng.bind(this), -0.04, 0.04), y: between(this.rng.bind(this), -0.04, 0.04),
        until: t + between(this.rng.bind(this), 0.5, 2) }
    }
    if (input.listening) Object.assign(target, { gaze_x: 0, gaze_y: -0.6 })
    else if (!input.thinking && input.pointer) Object.assign(target, { gaze_x: input.pointer.x, gaze_y: input.pointer.y })
    else if (input.speaking) Object.assign(target, { gaze_x: 0, gaze_y: 0 })

    const out: Params = { eye_l: 1, eye_r: 1, mouth_open: 0, mouth_form: 0, eye_smile_l: 0, eye_smile_r: 0,
      brow_l_y: 0, brow_r_y: 0, gaze_x: 0, gaze_y: 0, head_x: 0, head_y: 0, head_z: 0, body_x: 0, cheek: 0 }
    for (const key of Object.keys(out)) {
      let spring = this.springs.get(key)
      if (!spring) this.springs.set(key, (spring = new Spring(out[key]!, key.startsWith('gaze') ? 0.15 : 0.35)))
      out[key] = spring.step(target[key] ?? out[key]!, dt)
    }

    // 시선이 먼저 가고 머리가 늦게 따라간다.
    out.head_x! += this.head.x.step(out.gaze_x! * 8, dt)
    out.head_y! += this.head.y.step(out.gaze_y! * 5, dt)
    out.gaze_x! += this.saccade.x
    out.gaze_y! += this.saccade.y

    // idle: 숨(주기가 천천히 흔들림)과 주기가 다른 머리 흔들림.
    const period = 4.25 + 0.4 * Math.sin((2 * Math.PI * t) / 47)
    this.breathPhase += (2 * Math.PI * dt) / period
    out.breath = 0.5 + 0.5 * Math.sin(this.breathPhase)
    const wave = (seconds: number, shift: number) => Math.sin((2 * Math.PI * t) / seconds + shift)
    out.head_x! += 1.5 * (wave(7, 0) + wave(11, 1.7) + wave(17, 4.1)) / 3
    out.head_y! += 1.0 * (wave(11, 0.6) + wave(17, 2.2)) / 2
    out.head_z! += 1.2 * (wave(17, 3.3) + wave(7, 5.0)) / 2
    out.body_x! += 1.0 * wave(13, 1.1)

    // speech
    if (input.speaking) out.mouth_open = Math.min(1, Math.max(0, input.mouth))

    // reaction
    this.reactions = this.reactions.filter(({ reaction, start }) => t < start + reaction.length)
    for (const { reaction, start } of this.reactions) {
      if (t < start) continue
      for (const [key, value] of Object.entries(reaction.at((t - start) / reaction.length))) {
        if (key === 'eye_l' || key === 'eye_r') out[key] = Math.min(out[key]!, value)
        else if (key === 'mouth_open') out[key] = Math.max(out[key]!, value)
        else out[key] = (out[key] ?? 0) + value
      }
    }

    const open = this.blink(conversing ? Math.min(pose.blink, 3.5) : pose.blink)
    out.eye_l! *= open
    out.eye_r! *= open
    return out
  }

  /** 눈 뜬 정도(1=뜸). 감기 80ms, 감은 채 50ms, 뜨기 120ms. */
  private blink(mean: number): number {
    const t = this.t
    if (this.blinkStart < 0) {
      if (t < this.nextBlink) return 1
      this.blinkStart = t
    }
    const elapsed = t - this.blinkStart
    if (elapsed < 0.08) return 1 - elapsed / 0.08
    if (elapsed < 0.13) return 0
    if (elapsed < 0.25) return (elapsed - 0.13) / 0.12
    this.blinkStart = -1
    // 15%는 곧바로 한 번 더.
    const again = !this.doubleBlink && this.rng() < 0.15
    this.doubleBlink = again
    this.nextBlink = t + (again ? 0.1 : Math.max(0.8, gamma4(this.rng.bind(this), mean)))
    return 1
  }
}
