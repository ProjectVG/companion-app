/**
 * 엔진 SSE 연결(architecture.md 5.3). main에 하나만 둔다.
 * - 처음과 reset 뒤에는 ?tail=300, 끊겼다 다시 붙을 때는 Last-Event-ID.
 * - 붙은 직후 health.session_epoch가 달라졌으면 reset으로 처리한다(끊긴 동안의 wipe).
 */
import type { EngineDelta, EngineEvent, EventsPage, Presence } from '../../shared/engine-types'
import { CHARACTER_PATH, type EngineClient } from './engine'

export interface SseFrame {
  event: string
  data: string
  id?: string
}

export class SseParser {
  private buffer = ''
  private event = ''
  private data: string[] = []
  private id: string | undefined

  feed(chunk: string): SseFrame[] {
    this.buffer += chunk
    const lines = this.buffer.split('\n')
    this.buffer = lines.pop() ?? ''
    const frames: SseFrame[] = []
    for (const raw of lines) {
      const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
      if (line === '') {
        if (this.data.length) frames.push({ event: this.event || 'message', data: this.data.join('\n'), id: this.id })
        this.event = ''
        this.data = []
        this.id = undefined
        continue
      }
      if (line.startsWith(':')) continue
      const colon = line.indexOf(':')
      const field = colon < 0 ? line : line.slice(0, colon)
      const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '')
      if (field === 'event') this.event = value
      else if (field === 'data') this.data.push(value)
      else if (field === 'id') this.id = value
    }
    return frames
  }
}

export interface SseHandlers {
  onEvents(events: EngineEvent[]): void
  onDelta(delta: EngineDelta): void
  onPresence?(presence: Presence): void
  onReset(): void
  onConnection(connected: boolean, epoch: string | null): void
}

export interface SseOptions {
  tail?: number
  backoffMs?: number[]
  /** 서버는 0.2초마다 keepalive를 보낸다. 이만큼 조용하면 끊긴 것으로 본다. */
  idleTimeoutMs?: number
}

export class EventConnection {
  private client: EngineClient | null = null
  private abort: AbortController | null = null
  private run = 0
  private lastSeq = 0
  private epoch: string | null = null

  constructor(private readonly handlers: SseHandlers, private readonly options: SseOptions = {}) {}

  get cursor(): number {
    return this.lastSeq
  }

  /** 엔진이 (다시) 떠서 주소가 바뀌어도 커서와 epoch는 유지한다. */
  connect(client: EngineClient): void {
    this.disconnect()
    this.client = client
    void this.loop(++this.run, client)
  }

  disconnect(): void {
    this.run += 1
    this.client = null
    this.abort?.abort()
    this.abort = null
  }

  private async loop(run: number, client: EngineClient): Promise<void> {
    const backoff = this.options.backoffMs ?? [500, 1000, 2000, 4000, 8000, 10_000]
    let failures = 0
    while (run === this.run && client === this.client) {
      const again = await this.stream(run, client, () => { failures = 0 }).catch(() => 'retry' as const)
      if (run !== this.run) return
      this.handlers.onConnection(false, this.epoch)
      if (again === 'now') continue
      const delay = backoff[Math.min(failures, backoff.length - 1)] ?? 1000
      failures += 1
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }

  private async stream(run: number, client: EngineClient, connected: () => void): Promise<'now' | 'retry'> {
    const abort = new AbortController()
    this.abort = abort
    const resume = this.lastSeq > 0
    const url = `${client.baseUrl}${CHARACTER_PATH}/events${resume ? '' : `?tail=${this.options.tail ?? 300}`}`
    const headers = { ...client.headers, ...(resume ? { 'Last-Event-ID': String(this.lastSeq) } : {}) }
    const idleMs = this.options.idleTimeoutMs ?? 5000
    let idle = setTimeout(() => abort.abort(), idleMs)
    try {
      const response = await fetch(url, { headers, signal: abort.signal })
      if (!response.ok || !response.body) return 'retry'
      const { session_epoch: epoch } = await client.health()
      if (run !== this.run) return 'retry'
      const changed = this.epoch !== null && epoch !== this.epoch
      this.epoch = epoch
      if (changed) {
        this.reset()
        if (resume) return 'now'
      }
      connected()
      this.handlers.onConnection(true, epoch)
      const parser = new SseParser()
      const decoder = new TextDecoder()
      for await (const chunk of response.body) {
        clearTimeout(idle)
        idle = setTimeout(() => abort.abort(), idleMs)
        for (const frame of parser.feed(decoder.decode(chunk, { stream: true }))) {
          if (run !== this.run) return 'retry'
          if (frame.event === 'reset') {
            // 서버는 이어서 처음부터 전부 보낸다. 끊고 tail로 다시 붙는다.
            this.reset()
            this.epoch = null
            return 'now'
          }
          this.apply(frame)
        }
      }
      return 'retry'
    } finally {
      clearTimeout(idle)
      abort.abort()
    }
  }

  private apply(frame: SseFrame): void {
    if (frame.event === 'events') {
      const page = JSON.parse(frame.data) as EventsPage
      const fresh = page.events.filter((event) => event.seq > this.lastSeq)
      this.lastSeq = Math.max(this.lastSeq, page.last_seq)
      if (fresh.length) this.handlers.onEvents(fresh)
    } else if (frame.event === 'delta') {
      this.handlers.onDelta(JSON.parse(frame.data) as EngineDelta)
    } else if (frame.event === 'presence') {
      this.handlers.onPresence?.(JSON.parse(frame.data) as Presence)
    }
  }

  private reset(): void {
    this.lastSeq = 0
    this.handlers.onReset()
  }
}
