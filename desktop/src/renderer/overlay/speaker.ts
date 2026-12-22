/**
 * 말풍선과 목소리의 순서(m2-overlay-design.md 대화의 흐름).
 * - 목소리가 있으면 문장의 첫 소리가 날 때 글자가 나온다(합성이 0.7초 넘게 늦으면 글부터). 없으면 바로 나온다.
 * - 입력칸을 쓰는 중이거나 내려가 있으면 미루고, 기본 앱 대화를 보고 있으면 말풍선 없이 말만 한다.
 * - 목소리가 실패하면 남은 글을 그대로 보여 준다. 대화를 막지 않는다.
 */
import { MAX_SENTENCE, cut } from './sentences'

export interface Line {
  /** 말풍선 하나(메시지)를 가리킨다. */
  key: string
  text: string
}

export interface Bubble {
  key: string
  text: string
  pinned: boolean
  /**
   * 글이 목소리에 맞춰 나오는 중이면 어디까지 보이는지(O7). base 글자는 이미 보이고, at(ms, deps.now 기준)부터
   * 초당 cps 글자씩 늘어난다. null이면 다 보인다. 글은 처음부터 자리를 차지해 말풍선 크기가 흔들리지 않는다.
   */
  reveal: { base: number; at: number; cps: number } | null
}

/** now(ms)에 보이는 글자 수. */
export function visibleChars(bubble: Bubble, now: number): number {
  const { reveal, text } = bubble
  if (!reveal) return text.length
  return Math.min(text.length, reveal.base + Math.max(0, Math.floor(((now - reveal.at) * reveal.cps) / 1000)))
}

export interface SpeakerDeps {
  /** 목소리를 낼 수 있는가. */
  voiceReady(): boolean
  /**
   * 문장을 소리로 낸다. 첫 소리에 onStart를 부르고 소리가 끝나면 true, 실패하면 false.
   * 소리가 다 도착해 길이(초)를 알게 되면 onLength를 부른다. 글이 거기에 맞춰 속도를 고친다.
   */
  sound(text: string, onStart: () => void, onLength?: (seconds: number) => void): Promise<boolean>
  stopSound(): void
  /** 목소리가 없을 때 입을 움직일 시간을 알린다. */
  flap?(ms: number): void
  show(bubble: Bubble | null): void
  wait(ms: number): Promise<void>
  /** 목소리가 있을 때 글이 나오는 초당 글자 수. 없거나 0이면 글을 한 번에 보인다. */
  pace?(): number
  now?(): number
}

/** 한 쪽에 담는 글자 수(최대 5줄). */
const PAGE = 90
const READ_MS = 90
const MIN_HOLD_MS = 4000
/** 첫 소리가 이만큼(ms) 안에 안 오면 글부터 보인다. 음성 합성이 느려도 말풍선이 늦게 뜨지 않는다. */
const FIRST_SOUND_MS = 700

/** 같은 답에서 나온 메시지들은 `turn:index` 키를 쓴다. 조용히 하기는 그 답에만 건다. */
const turnOf = (key: string) => key.replace(/:\d+$/, '')

export class Speaker {
  private queue: Line[] = []
  private bubble: Bubble | null = null
  private running = false
  private held = false
  private hidden = false
  private hovering = false
  /** 조용히 시킨 답. 다음 답은 다시 소리를 낸다. */
  private mutedTurn = ''
  private turn = ''
  private generation = 0
  private hideAt = 0
  speaking = false

  constructor(private readonly deps: SpeakerDeps) {}

  say(key: string, text: string): void {
    // 음성 서버가 한 번에 받는 상한(120자)을 넘는 글은 나눠서 보낸다. 그대로 보내면 거절당해 소리도 말풍선도 영영 안 나온다.
    for (const piece of text.length > MAX_SENTENCE ? cut(text) : [text]) this.queue.push({ key, text: piece })
    void this.run()
  }

  /** 입력 중·전체 화면: 새 말을 미룬다. */
  setHeld(held: boolean): void {
    this.held = held
    if (!held) void this.run()
  }

  /** 기본 앱 대화를 보는 중: 말풍선은 띄우지 않는다. */
  setBubbleHidden(hidden: boolean): void {
    this.hidden = hidden
    this.render()
  }

  hover(on: boolean): void {
    this.hovering = on
    if (!on) void this.expire(this.generation)
  }

  togglePin(): void {
    if (!this.bubble) return
    this.bubble = { ...this.bubble, pinned: !this.bubble.pinned }
    this.render()
    if (!this.bubble.pinned) void this.expire(this.generation)
  }

  /** 소리만 멈춘다. 글자는 끝까지 보인다. */
  hush(): void {
    if (!this.speaking) return
    this.mutedTurn = this.turn
    this.deps.stopSound()
  }

  /** 말풍선을 닫고 남은 말도 지운다. */
  close(): void {
    this.queue = []
    this.generation += 1
    this.deps.stopSound()
    this.bubble = null
    this.render()
  }

  private async run(): Promise<void> {
    if (this.running) return
    this.running = true
    while (this.queue.length && !this.held) {
      const generation = this.generation
      const line = this.queue.shift()!
      this.turn = turnOf(line.key)
      const muted = () => this.mutedTurn === turnOf(line.key)
      let shown = false
      // cps: 글이 나오는 속도. 0이면 한 번에.
      const reveal = (cps = 0) => {
        if (shown || generation !== this.generation) return
        shown = true
        this.append(line, cps)
      }
      // 앞 말풍선을 읽을 틈.
      if (this.bubble && this.bubble.key !== line.key) await this.deps.wait(600)
      if (this.deps.voiceReady() && !muted()) {
        this.speaking = true
        const pace = () => this.deps.pace?.() ?? 0
        void this.deps.wait(FIRST_SOUND_MS).then(() => reveal(pace()))
        const sounded = await this.deps.sound(line.text, () => reveal(pace()),
          (seconds) => generation === this.generation && this.retime(seconds))
        this.speaking = false
        reveal()
        this.settle(generation)
        if (!sounded && !muted()) await this.readAloud(line.text)
      } else {
        // 소리가 없으면 읽는 시간에 맞춰 나온다.
        reveal(line.text.length / (Math.min(6000, line.text.length * READ_MS) / 1000))
        await this.readAloud(line.text)
        this.settle(generation)
      }
    }
    this.running = false
    if (!this.queue.length) void this.expire(this.generation)
  }

  /** 소리 없이: 글자 흐름에 맞춰 입을 움직이고 읽을 시간을 둔다. */
  private async readAloud(text: string): Promise<void> {
    const ms = Math.min(6000, text.length * READ_MS)
    this.speaking = true
    this.deps.flap?.(ms)
    await this.deps.wait(ms)
    this.speaking = false
  }

  private append(line: Line, cps: number): void {
    const same = this.bubble?.key === line.key && this.bubble.text.length + line.text.length <= PAGE
    const base = same ? this.bubble!.text.length + 1 : 0
    this.bubble = { key: line.key, text: same ? `${this.bubble!.text} ${line.text}` : line.text,
      pinned: this.bubble?.pinned ?? false,
      reveal: cps > 0 ? { base, at: this.deps.now?.() ?? Date.now(), cps } : null }
    this.render()
  }

  /** 문장의 소리가 끝났다: 남은 글을 다 보인다. */
  private settle(generation: number): void {
    if (generation !== this.generation || !this.bubble?.reveal) return
    this.bubble = { ...this.bubble, reveal: null }
    this.render()
  }

  /** 소리의 길이를 알게 됐다: 남은 글이 소리가 끝날 때 함께 끝나도록 속도를 고친다. */
  private retime(seconds: number): void {
    const bubble = this.bubble
    if (!bubble?.reveal || !(seconds > 0)) return
    const now = this.deps.now?.() ?? Date.now()
    const shown = visibleChars(bubble, now)
    const left = bubble.text.length - shown
    const remaining = Math.max(0.25, seconds - (now - bubble.reveal.at) / 1000)
    this.bubble = { ...bubble, reveal: { base: shown, at: now, cps: left / remaining } }
    this.render()
  }

  private render(): void {
    this.deps.show(this.hidden ? null : this.bubble)
  }

  /** 다 읽을 시간이 지나면 사라진다. 고정했거나 마우스를 올려 두면 남는다. */
  private async expire(generation: number): Promise<void> {
    if (!this.bubble) return
    const ms = Math.max(MIN_HOLD_MS, this.bubble.text.length * READ_MS)
    const token = ++this.hideAt
    await this.deps.wait(ms)
    if (token !== this.hideAt || generation !== this.generation || this.running || this.hovering || this.bubble?.pinned) return
    this.bubble = null
    this.render()
  }
}
