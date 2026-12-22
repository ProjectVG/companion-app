/**
 * 통화에서 서하가 말하는 순서와 끼어들기(screens.md 3절, engine-api E17). DOM에 기대지 않는다.
 * 답은 문장 단위로 말하고, 사용자가 끼어들면 그때까지 들린 글자까지만 기록에 남기게 한다.
 */
import type { Spoken } from '../../shared/call'
import { SentenceFeeder } from '../overlay/sentences'

export interface TalkDeps {
  /** 문장을 소리로 낸다. 첫 소리에 onStart를 부르고, 끝나거나 멈추면 돌아온다. */
  speak(text: string, onStart: () => void): Promise<void>
  /** 지금 소리를 멈추고, 그 문장에서 들린 비율(0..1)을 돌려준다. */
  stop(): number
  send(text: string): Promise<void>
  cancel(spoken: Spoken): Promise<void>
  subtitle(text: string): void
  /** 말하기가 끝나 조용해졌다. */
  quiet?(): void
}

interface Line {
  /** 빈 값이면 기록에 남지 않는 말("여보세요"). */
  turn: string
  index: number
  /** 메시지 안에서의 글자 위치(코드 포인트). */
  start: number
  end: number
  text: string
}

interface Turn {
  id: string
  attempt: number
  /** 답이 다 만들어졌다. */
  done: boolean
  /** 끝까지 들린 곳. */
  index: number
  chars: number
}

const count = (text: string) => [...text].length

export class Talk {
  private queue: Line[] = []
  private current: Line | null = null
  private turn: Turn | null = null
  private feeder = new SentenceFeeder()
  private cursors = new Map<string, number>()
  private muted = new Set<string>()
  private running = false
  private generation = 0
  private cancelling: Promise<void> = Promise.resolve()

  constructor(private readonly deps: TalkDeps) {}

  get speaking(): boolean {
    return this.current !== null
  }

  /** 말하는 중이거나 답을 만드는 중. */
  get busy(): boolean {
    return this.speaking || this.queue.length > 0 || (!!this.turn && !this.turn.done)
  }

  started(turnId: string, attempt: number): void {
    if (this.muted.has(`${turnId}:${attempt}`)) return
    if (this.turn?.id !== turnId || this.turn.attempt !== attempt) {
      this.turn = { id: turnId, attempt, done: false, index: 0, chars: 0 }
    }
  }

  /** 흐르는 초안(final=false)이나 확정된 답. */
  feed(turnId: string, attempt: number, messages: string[], final: boolean): void {
    const turn = `${turnId}:${attempt}`
    if (this.muted.has(turn)) return
    this.started(turnId, attempt)
    messages.forEach((message, index) => {
      const key = `${turn}:${index}`
      for (const sentence of this.feeder.take(key, message, final)) {
        const at = message.indexOf(sentence, this.cursors.get(key) ?? 0)
        const from = at < 0 ? this.cursors.get(key) ?? 0 : at
        this.cursors.set(key, from + sentence.length)
        const start = count(message.slice(0, from))
        this.queue.push({ turn, index, start, end: start + count(sentence), text: sentence })
      }
    })
    if (final) this.turn!.done = true
    void this.run()
  }

  failed(turnId: string): void {
    if (this.turn?.id === turnId) this.turn.done = true
  }

  /** 기록에 남기지 않는 짧은 말. */
  say(text: string): void {
    this.queue.push({ turn: '', index: 0, start: 0, end: 0, text })
    void this.run()
  }

  /** 사용자가 말하기 시작했다. 멈출 것이 있었으면 true. */
  interrupt(): boolean {
    const turn = this.turn
    const unfinished = !!turn && (!turn.done || this.queue.some((line) => line.turn)
      || this.current?.turn === `${turn.id}:${turn.attempt}`)
    if (!unfinished && !this.speaking && !this.queue.length) return false
    const line = this.current
    this.generation += 1
    this.current = null
    this.queue = []
    const heard = line ? this.deps.stop() : 0
    this.deps.subtitle('')
    if (turn && unfinished) {
      const key = `${turn.id}:${turn.attempt}`
      const partial = line?.turn === key
      this.muted.add(key)
      this.turn = null
      const spoken = {
        turnId: turn.id, attempt: turn.attempt,
        messageIndex: partial ? line.index : turn.index,
        chars: partial ? line.start + Math.round((line.end - line.start) * heard) : turn.chars,
      }
      this.cancelling = this.deps.cancel(spoken).catch(() => {})
    }
    return true
  }

  /** 받아 적은 말. 취소가 끝난 뒤에 보내야 끼어든 말이 취소한 턴에 묶이지 않는다. */
  async heard(text: string): Promise<void> {
    await this.cancelling
    await this.deps.send(text)
  }

  private async run(): Promise<void> {
    if (this.running) return
    this.running = true
    while (this.queue.length) {
      const generation = this.generation
      const line = this.queue.shift()!
      this.current = line
      await this.deps.speak(line.text, () => {
        if (generation === this.generation) this.deps.subtitle(line.text)
      })
      if (generation !== this.generation) continue
      this.deps.subtitle(line.text)
      this.current = null
      if (this.turn && line.turn === `${this.turn.id}:${this.turn.attempt}`) {
        this.turn.index = line.index
        this.turn.chars = line.end
      }
    }
    this.running = false
    this.deps.quiet?.()
  }
}
