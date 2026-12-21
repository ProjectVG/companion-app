/**
 * 층 합성 연출(character-direction.md 2~5절): idle·blink·activity·emotion·attention·speech·reaction.
 * 프레임마다 update(dt)가 표준 파라미터 값 한 벌을 돌려준다. 렌더러를 몰라 시험할 수 있다.
 */
import type { AvatarMap } from '../../shared/pack-schema'
import type { Params } from './contract'
import { idleDelay, pickIdle, type IdleKind } from './idle'
import { between, gamma4, pickOther, type Rng } from './rng'
import { Spring } from './spring'

/** 모델과 상관없이 앱이 그리는 감정 효과(만푸 기호). 표정 파라미터가 약한 모델의 보조이자 서하 모델에서도 남는 보조 층. */
export type EffectKind = 'joy' | 'sorry' | 'sleepy' | 'surprise'
/** 같은 효과를 다시 보여 주기까지(초). 표정이 이어지는 동안 가끔만 반짝인다. */
const EFFECT_REPEAT_S: Record<EffectKind, number> = { joy: 9, sorry: 8, sleepy: 6, surprise: 1.5 }
const EFFECT_OF: Record<string, EffectKind> = { joy: 'joy', sorry: 'sorry', sad: 'sorry', troubled: 'sorry', sleepy: 'sleepy' }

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
  /** 캐릭터 머리 기준 커서 방향(-1..1). 없으면 null */
  pointer: { x: number; y: number } | null
  /** 커서가 멈춘 지 몇 초. 오래 멈추면 흥미가 식는다. */
  pointerIdle?: number
  /** 지금 시각(0~23). 시험에서 바꾼다. 없으면 시계. */
  hour?: number
  /** 앉은 자리 */
  perch?: 'none' | 'window' | 'taskbar' | 'falling'
  /** 구석에 숨었나, 얼굴을 내밀었나 */
  dock?: '' | 'left' | 'right'
  peeking?: boolean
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

/**
 * 팩에 표정이 없을 때 쓰는 값(O8). 시험 모델처럼 눈웃음·볼 파라미터가 없어도 구분되게
 * 눈 뜬 정도(eye_l/r, 곱), 입꼬리, 눈썹 높이·각도, 시선·머리로 만든다. 없는 파라미터는 렌더러가 건너뛴다.
 * eye_l/r는 목표 뜬 정도로 가중치만큼 섞이고, 나머지는 가중치를 곱해 더한다.
 */
const EXPRESSIONS: Record<string, Params> = {
  neutral: {},
  // 기쁨: 눈이 살짝 가늘어지며 웃고, 입꼬리와 눈썹이 올라가고, 고개가 가볍게 기운다.
  joy: { eye_smile_l: 0.9, eye_smile_r: 0.9, eye_l: 0.68, eye_r: 0.68, mouth_form: 1, brow_l_y: 0.35, brow_r_y: 0.35,
    cheek: 0.7, head_z: 10, head_y: 5, body_x: 3 },
  // 미안함: 눈썹 안쪽이 올라가 처지고, 입꼬리가 내려가고, 눈을 내리깔고 고개를 숙인다.
  sorry: { eye_l: 0.78, eye_r: 0.78, brow_l_y: 0.5, brow_r_y: 0.5, brow_l_angle: -0.8, brow_r_angle: 0.8,
    mouth_form: -0.9, gaze_y: -0.55, head_y: -16, head_z: -10, body_x: -3, cheek: 0.15 },
  // 졸림: 눈이 반쯤 감기고, 눈썹이 처지고, 고개가 떨어진다.
  sleepy: { eye_l: 0.3, eye_r: 0.3, brow_l_y: -0.3, brow_r_y: -0.3, mouth_form: -0.15, mouth_open: 0.14, gaze_y: -0.3,
    head_y: -14, head_z: 14, body_x: -4 },
  sad: { eye_l: 0.9, eye_r: 0.9, brow_l_y: -0.1, brow_r_y: -0.1, brow_l_angle: -0.45, brow_r_angle: 0.45,
    mouth_form: -0.4, gaze_y: -0.35, head_y: -5 },
  troubled: { brow_l_y: 0.3, brow_r_y: 0.3, brow_l_angle: -0.35, brow_r_angle: 0.35, mouth_form: -0.2, gaze_x: 0.3 },
  think: { brow_l_y: 0.3, gaze_y: 0.6, gaze_x: -0.4, head_z: 3 },
}
/** 이전 이름(smile)도 받는다. */
const ALIASES: Record<string, string> = { smile: 'joy' }
const MOODS: Record<string, string> = { joy: 'joy', hurt: 'sad', dismay: 'sorry', sleepy: 'sleepy' }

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
/** 올라가서(20%) 머물다(55%) 내려오는(25%) 모양. 0..1 */
const hold = (p: number) => p < 0.2 ? smooth(p / 0.2) : p < 0.75 ? 1 : smooth((1 - p) / 0.25)
function smooth(x: number): number {
  const c = Math.min(1, Math.max(0, x))
  return c * c * (3 - 2 * c)
}

const looks = (x: number, y: number, head: number, length: number, name: string): Reaction => ({
  name, length, at: (p) => ({ gaze_x: x * hold(p), gaze_y: y * hold(p), head_x: head * hold(p), head_y: (y < 0 ? -6 : y > 0 ? 4 : 0) * hold(p) }),
})

const REACTIONS: Record<string, Reaction[]> = {
  head: [
    { name: 'head_tilt', length: 1.2, at: (p) => ({ head_z: 10 * bump(p), eye_smile_l: bump(p), eye_smile_r: bump(p) }) },
    { name: 'head_surprise', length: 0.9, at: (p) => ({ head_y: 8 * bump(p), brow_l_y: bump(p), brow_r_y: bump(p) }) },
  ],
  body: [
    { name: 'body_sway', length: 1.0, at: (p) => ({ body_x: 8 * Math.sin(2 * Math.PI * p), head_x: -6 * bump(p) }) },
    { name: 'body_look', length: 1.1, at: (p) => ({ head_y: -10 * bump(p), gaze_y: -bump(p), brow_l_y: 0.6 * bump(p), brow_r_y: 0.6 * bump(p) }) },
  ],
  // 손 흔들기: 고개를 갸웃하며 몸을 흔들고 웃는다. 팩이 팔 파라미터(arm_r)를 연결했으면 팔도 올린다.
  wave: [{ name: 'wave', length: 1.5, at: (p) => ({ head_z: 8 * Math.sin(3 * Math.PI * p) * hold(p), body_x: 6 * bump(p),
    eye_smile_l: hold(p), eye_smile_r: hold(p), mouth_form: hold(p), arm_r: hold(p) * (0.75 + 0.25 * Math.sin(8 * Math.PI * p)) }) }],
  nod: [{ name: 'nod', length: 0.6, at: (p) => ({ head_y: -8 * bump(p) }) }],
  stretch: [{ name: 'stretch', length: 2.6, at: (p) => ({ head_y: 14 * hold(p), body_x: 4 * Math.sin(Math.PI * p * 2),
    eye_l: 1 - 0.9 * hold(p), eye_r: 1 - 0.9 * hold(p), mouth_open: 0.4 * hold(p), breath: 0.5 * hold(p), arm_l: hold(p), arm_r: hold(p) }) }],
  // 하품: 고개가 젖혀지며 입이 크게 벌어지고 눈이 감겼다가, 눈을 비비듯 고개를 숙인다.
  yawn: [{ name: 'yawn', length: 3.0, at: (p) => ({ head_y: p < 0.7 ? 9 * hold(p / 0.7) : -6 * bump((p - 0.7) / 0.3),
    mouth_open: 0.9 * hold(p), mouth_form: -0.2 * hold(p), eye_l: 1 - 0.95 * hold(p), eye_r: 1 - 0.95 * hold(p),
    brow_l_y: 0.5 * hold(p), brow_r_y: 0.5 * hold(p), breath: 0.6 * hold(p) }) }],
  // 딴 데 보기: 시선이 먼저 가고 머리가 늦게 따른다.
  look_left: [looks(-0.75, 0.05, -7, 2.2, 'look_left'), looks(-0.6, -0.3, -5, 1.8, 'look_left_down')],
  look_right: [looks(0.75, 0.05, 7, 2.2, 'look_right'), looks(0.6, -0.3, 5, 1.8, 'look_right_down')],
  look_down: [looks(0.1, -0.7, 0, 1.9, 'look_down')],
  look_up: [{ name: 'look_up', length: 2.2, at: (p) => ({ gaze_x: -0.35 * hold(p), gaze_y: 0.65 * hold(p), head_y: 5 * hold(p),
    head_z: 3 * hold(p), brow_l_y: 0.3 * hold(p), brow_r_y: 0.3 * hold(p) }) }],
  sigh: [{ name: 'sigh', length: 2.6, at: (p) => ({ breath: 0.7 * bump(Math.min(1, p * 1.3)), head_y: -7 * hold(p), mouth_open: 0.18 * bump(p),
    eye_l: 1 - 0.4 * hold(p), eye_r: 1 - 0.4 * hold(p), body_x: -2 * hold(p) }) }],
  hum: [{ name: 'hum', length: 3.2, at: (p) => ({ body_x: 5 * Math.sin(3 * Math.PI * p) * hold(p), head_z: 5 * Math.sin(3 * Math.PI * p + 1) * hold(p),
    eye_smile_l: 0.6 * hold(p), eye_smile_r: 0.6 * hold(p), mouth_form: 0.5 * hold(p) }) }],
  // 꾸벅 졸기: 고개가 천천히 떨어지다가 화들짝 들린다.
  nod_off: [{ name: 'nod_off', length: 3.6, at: (p) => {
    const down = p < 0.62 ? smooth(p / 0.62) : 0
    const snap = p >= 0.62 ? (p < 0.74 ? 1 - smooth((p - 0.62) / 0.12) : 0) : 0
    const jerk = p >= 0.62 && p < 0.8 ? 6 * Math.sin(Math.PI * (p - 0.62) / 0.18) : 0
    const open = p >= 0.66 && p < 0.9 ? bump((p - 0.66) / 0.24) : 0
    return { head_y: -16 * (down + snap) + jerk, head_z: 5 * (down + snap),
      eye_l: 1 - 0.85 * (down + snap) + 0.2 * open, eye_r: 1 - 0.85 * (down + snap) + 0.2 * open,
      brow_l_y: 0.5 * open, brow_r_y: 0.5 * open }
  } }],
  // 놀람(앉은 창이 사라져 떨어질 때)과 착지.
  startle: [{ name: 'startle', length: 0.9, at: (p) => ({ head_y: 10 * hold(p), brow_l_y: hold(p), brow_r_y: hold(p), mouth_open: 0.45 * hold(p),
    eye_smile_l: -0.3 * hold(p), eye_smile_r: -0.3 * hold(p) }) }],
  land: [{ name: 'land', length: 0.6, at: (p) => ({ head_y: -8 * bump(p), body_x: 2 * Math.sin(2 * Math.PI * p), breath: 0.4 * bump(p) }) }],
}

const IDLE_KINDS = new Set<string>(['stretch', 'yawn', 'look_left', 'look_right', 'look_down', 'look_up', 'sigh', 'hum', 'nod_off'])

/** 표정 이름의 가중치가 이 아래면 계산하지 않는다. */
const EPS = 0.004

export class Director {
  private t = 0
  private nextBlink: number
  private blinkStart = -1
  private blinkScale = 1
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
  private readonly head = { x: new Spring(0, 0.5), y: new Spring(0, 0.5) }
  private readonly emotions = new Map<string, Spring>()
  private nextIdle: number
  private readonly recentIdle: IdleKind[] = []
  private forced: { name: string; until: number } | null = null
  private lastPerch: DirectorInput['perch'] = 'none'
  private lastGaze = { x: 0, y: 0 }
  /** 마지막 update에서 값이 움직이는 중인가(렌더러가 프레임 수를 정하는 데 쓴다). */
  busy = false
  /** 마지막으로 고른 표정과 졸림(시험·확인용). */
  lastExpression = 'neutral'
  sleepiness = 0

  private fxWanted = ''
  private readonly fxNext: Partial<Record<EffectKind, number>> = {}

  constructor(private readonly options: { rng?: Rng; map?: AvatarMap; onEffect?: (kind: EffectKind) => void } = {}) {
    this.nextBlink = 1 + this.rng() * 2
    this.nextIdle = 12 + this.rng() * 20
  }

  private rng(): number {
    return (this.options.rng ?? Math.random)()
  }

  /** 말 걸기·누르기처럼 사용자가 건드린 순간. */
  touch(): void {
    this.lastInteraction = this.t
    this.lastTalk = this.t
  }

  private effect(kind: EffectKind, force = false): void {
    if (!force && this.t < (this.fxNext[kind] ?? 0)) return
    this.fxNext[kind] = this.t + EFFECT_REPEAT_S[kind]
    this.options.onEffect?.(kind)
  }

  /** 잠시 표정을 덮는다(답을 만들지 못했을 때의 "미안"). */
  emote(name: string, seconds: number): void {
    this.forced = { name, until: this.t + seconds }
  }

  /** kind: head·body(누르기), wave, nod, stretch, yawn… 시작하면 고른 변형의 이름. */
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
    if (reaction.name === 'startle' || reaction.name === 'head_surprise') this.effect('surprise')
    return reaction.name
  }

  /** 졸린 정도 0..1: 밤·새벽, 일과가 잠·아침, 오래 가만히 있을 때. 대화 중에는 반쯤 깬다. */
  private sleepy(input: DirectorInput, hour: number, talking: boolean, quiet: number): number {
    if (input.mood === 'sleepy' || input.activity === 'sleep') return 1
    let z = hour >= 23 || hour < 5 ? 0.85 : hour < 7 ? 0.45 : hour >= 22 ? 0.35 : 0
    if (input.activity === 'morning') z = Math.max(z, 0.4)
    if (input.activity === 'evening') z += 0.05
    z += Math.min(0.3, quiet / 3600)
    return Math.min(1, z) * (talking ? 0.55 : 1)
  }

  update(dt: number, input: DirectorInput): Params {
    this.t += dt
    const t = this.t
    const hour = input.hour ?? new Date().getHours()
    const talking = input.listening || input.thinking || input.speaking
    if (talking) {
      this.lastTalk = t
      this.lastInteraction = t
    }
    if (this.wasSpeaking && !input.speaking) this.react('nod', 0.1)
    this.wasSpeaking = input.speaking
    // 앉은 창이 사라져 떨어지면 놀라고, 땅에 닿으면 사뿐히 내려선다.
    if (input.perch !== this.lastPerch) {
      if (input.perch === 'falling') this.react('startle', 0)
      else if (this.lastPerch === 'falling') this.react('land', 0)
      this.lastPerch = input.perch
    }

    // 활동 자세. 대화 중에는 풀고, 끊기면 0.5초에 걸쳐 돌아간다.
    const dozing = !talking && t - this.lastInteraction > DOZE_AFTER_S
    const pose = input.together === 'focus' || dozing ? READING
      : input.together === 'rest' ? RESTING : POSES[input.activity] ?? POSES.day_off!
    const conversing = talking || (t - this.lastTalk < TALK_POSE_S && input.together !== 'focus')

    const target: Params = conversing ? {} : { ...pose.params }
    if (input.perch === 'window' && !conversing) Object.assign(target, { head_y: -4, gaze_y: -0.25 })

    // 표정: 감정 → 가중치 스프링(2초에 걸쳐 섞는다). 졸림은 시간대·일과에서도 온다.
    const quiet = t - this.lastInteraction
    const mood = this.forced && t < this.forced.until ? this.forced.name
      : input.peeking ? 'joy' : input.mood
    const named = input.thinking ? 'think'
      : this.options.map?.mood_map[mood] ?? MOODS[mood] ?? (mood in EXPRESSIONS || mood in ALIASES ? mood : 'neutral')
    const wanted = this.options.map?.expressions[named] ? named : ALIASES[named] ?? named
    this.lastExpression = wanted
    this.sleepiness = this.sleepy(input, hour, talking, quiet)
    // 감정 효과: 표정이 바뀌는 순간에 한 번, 이어지는 동안은 가끔.
    const shown = EFFECT_OF[wanted]
    if (shown) this.effect(shown, wanted !== this.fxWanted)
    this.fxWanted = wanted
    if (this.sleepiness > 0.5 && !input.dock) this.effect('sleepy')
    const goals = new Map<string, number>([[wanted, input.peeking ? 0.6 : 1]])
    if (this.sleepiness > 0.05) goals.set('sleepy', this.sleepiness * (wanted === 'neutral' || wanted === 'sleepy' ? 1 : 0.45))
    for (const name of goals.keys()) if (!this.emotions.has(name)) this.emotions.set(name, new Spring(0, 1.0))
    let eyeFactor = 1
    const additive: Params = {}
    let settling = false
    for (const [name, spring] of this.emotions) {
      const goal = goals.get(name) ?? 0
      const weight = spring.step(goal, dt)
      if (Math.abs(weight - goal) > 0.02) settling = true
      if (weight < EPS && goal === 0) {
        this.emotions.delete(name)
        continue
      }
      const custom = this.options.map?.expressions[name]
      const params = custom && !('file' in custom) ? custom as Params : EXPRESSIONS[name] ?? {}
      for (const [key, value] of Object.entries(params)) {
        if (key === 'eye_l' || key === 'eye_r') {
          if (key === 'eye_l') eyeFactor *= 1 - weight * (1 - value)
        } else additive[key] = (additive[key] ?? 0) + weight * value
      }
    }

    // 시선: 입력칸(아래)·정면·커서. 가끔 아주 조금 튄다.
    if (t > this.saccade.until) {
      this.saccade = { x: between(this.rng.bind(this), -0.04, 0.04), y: between(this.rng.bind(this), -0.04, 0.04),
        until: t + between(this.rng.bind(this), 0.5, 2) }
    }
    // 커서가 멈춰 있으면 6초 뒤부터 30초에 걸쳐 흥미가 식는다(사라지지는 않는다). 구석에서 내민 때는 늘 쫓는다.
    const interest = input.peeking ? 1 : Math.max(0.3, 1 - Math.max(0, (input.pointerIdle ?? 0) - 6) / 30)
    const gaze = { x: 0, y: 0 }
    if (input.listening) Object.assign(gaze, { x: 0, y: -0.6 })
    else if (!input.thinking && input.pointer) Object.assign(gaze, { x: input.pointer.x * interest, y: input.pointer.y * interest })
    // 시선이 크게 옮겨 가면 눈을 한 번 깜빡인다(character-direction.md 2절).
    if (Math.hypot(gaze.x - this.lastGaze.x, gaze.y - this.lastGaze.y) > 0.8 && this.blinkStart < 0 && t + 0.4 < this.nextBlink) {
      this.nextBlink = t + 0.12
    }
    this.lastGaze = gaze
    // 볼 곳이 있을 때만 시선을 정한다. 없으면 활동 자세의 시선(책 읽을 때 아래 등)이 남는다.
    if (input.listening || (!input.thinking && input.pointer)) Object.assign(target, { gaze_x: gaze.x, gaze_y: gaze.y })
    else if (input.speaking) Object.assign(target, { gaze_x: 0, gaze_y: 0 })

    const out: Params = { eye_l: 1, eye_r: 1, mouth_open: 0, mouth_form: 0, eye_smile_l: 0, eye_smile_r: 0,
      brow_l_y: 0, brow_r_y: 0, brow_l_angle: 0, brow_r_angle: 0, gaze_x: 0, gaze_y: 0, head_x: 0, head_y: 0, head_z: 0,
      body_x: 0, cheek: 0 }
    for (const key of Object.keys(out)) {
      let spring = this.springs.get(key)
      if (!spring) this.springs.set(key, (spring = new Spring(out[key]!, key.startsWith('gaze') ? 0.2 : 0.35)))
      out[key] = spring.step(target[key] ?? out[key]!, dt)
    }
    out.eye_l! *= eyeFactor
    out.eye_r! *= eyeFactor
    for (const [key, value] of Object.entries(additive)) out[key] = (out[key] ?? 0) + value

    // 시선이 먼저 가고 머리가 늦게 따라간다.
    out.head_x! += this.head.x.step(out.gaze_x! * 8, dt)
    out.head_y! += this.head.y.step(out.gaze_y! * 5, dt)
    out.gaze_x! += this.saccade.x
    out.gaze_y! += this.saccade.y

    // idle: 숨(주기가 천천히 흔들림)과 주기가 다른 머리 흔들림. 졸리면 숨이 느리다.
    const period = (4.25 + 0.4 * Math.sin((2 * Math.PI * t) / 47)) * (1 + 0.35 * this.sleepiness)
    this.breathPhase += (2 * Math.PI * dt) / period
    out.breath = 0.5 + 0.5 * Math.sin(this.breathPhase)
    const wave = (seconds: number, shift: number) => Math.sin((2 * Math.PI * t) / seconds + shift)
    out.head_x! += 1.5 * (wave(7, 0) + wave(11, 1.7) + wave(17, 4.1)) / 3
    out.head_y! += 1.0 * (wave(11, 0.6) + wave(17, 2.2)) / 2
    out.head_z! += 2.4 * (wave(17, 3.3) + wave(7, 5.0)) / 2
    out.body_x! += 2.0 * wave(13, 1.1)
    if (input.perch === 'window') out.body_x! += 1.6 * wave(5.5, 0.4)
    // 구석에서 얼굴을 내밀면 화면 안쪽으로 고개를 기울인다.
    if (input.peeking) out.head_z! += input.dock === 'right' ? 6 : -6

    // 대기 동작: 시간대·기분·일과로 고르고, 간격은 매번 다르다. 대화 중이거나 다른 동작 중이면 미룬다.
    if (!conversing && !input.speaking && !this.reactions.length && t >= this.nextIdle && !(input.dock && !input.peeking)) {
      const quietMinutes = quiet / 60
      const context = { hour, activity: input.activity, mood: input.mood, sleepy: this.sleepiness, quietMinutes,
        perched: input.perch === 'window', recent: this.recentIdle }
      const kind = pickIdle(this.rng.bind(this), context)
      const started = this.react(kind, 0)
      // 큰 동작이 한도에 걸렸으면 다른 것을 고른다.
      const done = started ?? (IDLE_KINDS.has(kind) ? this.react('look_down', 0) : null)
      if (done) {
        this.recentIdle.push(kind)
        if (this.recentIdle.length > 4) this.recentIdle.shift()
      }
      this.nextIdle = t + idleDelay(this.rng.bind(this), context)
    } else if (t >= this.nextIdle) {
      this.nextIdle = t + 4 + this.rng() * 8
    }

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

    const open = this.blink(conversing ? Math.min(pose.blink, 3.5) : pose.blink, 1 + 1.4 * this.sleepiness)
    out.eye_l! *= open
    out.eye_r! *= open

    // 깜빡임(0.25초)은 30fps로도 충분해 움직임으로 세지 않는다.
    this.busy = this.reactions.length > 0 || settling || talking
      || (input.pointerIdle !== undefined && input.pointerIdle < 1.5 && !!input.pointer)
    return out
  }

  /** 눈 뜬 정도(1=뜸). 감기 80ms, 감은 채 50ms, 뜨기 120ms. 졸리면 더 느리게 감긴다. */
  private blink(mean: number, scale: number): number {
    const t = this.t
    if (this.blinkStart < 0) {
      if (t < this.nextBlink) return 1
      this.blinkStart = t
      this.blinkScale = scale
    }
    const s = this.blinkScale
    const elapsed = t - this.blinkStart
    if (elapsed < 0.08 * s) return 1 - elapsed / (0.08 * s)
    if (elapsed < 0.13 * s) return 0
    if (elapsed < 0.25 * s) return (elapsed - 0.13 * s) / (0.12 * s)
    this.blinkStart = -1
    // 15%는 곧바로 한 번 더.
    const again = !this.doubleBlink && this.rng() < 0.15
    this.doubleBlink = again
    this.nextBlink = t + (again ? 0.1 : Math.max(0.8, gamma4(this.rng.bind(this), mean)))
    return 1
  }
}
