/** 엔진 관리 실행 → SSE → 상태 저장소 → 창 배포를 잇는다. electron에 기대지 않아 시험에서 그대로 쓴다. */
import type { Spoken } from '../../shared/call'
import type { EngineDelta, EngineEvent, Presence, SearchHit } from '../../shared/engine-types'
import type { AppError, Page, Result, SendReceipt } from '../../shared/ipc'
import { josa } from '../../shared/names'
import { EngineClient } from '../clients/engine'
import { EventConnection, type SseOptions } from '../clients/sse'
import type { Store } from '../state/store'
import type { ProcessSupervisor, Status } from '../supervisor/process'

const RECENT_LIMIT = 300

export interface Outbox {
  events(events: EngineEvent[]): void
  delta(delta: EngineDelta): void
  /** 사용자가 대화 화면을 보고 있는가. 아니면 새 말을 안 읽음으로 센다. */
  watching?(): boolean
}

/** 엔진에 알리는 PC 상태(L6). */
export interface Availability {
  dnd: boolean
  locked: boolean
  fullscreen: boolean
  voice_ready: boolean
}

export class EventHub {
  private client: EngineClient | null = null
  private port: number | null = null
  private recent: EngineEvent[] = []
  private availability: Availability = { dnd: false, locked: false, fullscreen: false, voice_ready: false }
  /** 처음 받는 tail은 지난 기록이라 안 읽음으로 세지 않는다. */
  private liveSince = Date.now()
  private readonly connection: EventConnection

  constructor(
    supervisor: ProcessSupervisor,
    private readonly store: Store,
    private readonly outbox: Outbox,
    options: SseOptions = {},
    /** 앱을 켜기 전에 마지막으로 알린 말의 시각(ms). */
    private readonly seenUntil: () => number = () => Date.now(),
  ) {
    this.connection = new EventConnection({
      onEvents: (events) => this.accept(events),
      onDelta: (delta) => this.outbox.delta(delta),
      onPresence: (presence) => this.store.replace('presence', { current: presence }),
      onReset: () => {
        this.recent = []
        this.store.update('conversation', { lastSeq: 0, typing: false, unread: 0 })
      },
      onConnection: (connected, epoch) => {
        this.store.update('conversation', { connected })
        if (connected) this.store.update('engine', { sessionEpoch: epoch })
      },
    }, options)
    supervisor.on('status', (status) => this.follow(status))
  }

  async send(text: string, message_id: string, channel: 'messenger' | 'overlay' | 'call' = 'messenger',
    context?: Record<string, unknown>): Promise<Result<SendReceipt>> {
    const result = await this.call((client) => client.conversation(
      { type: 'input.submit', message_id, text, channel, ...(context ? { context } : {}) }), 'input.receipt')
    return result.ok
      ? { ok: true, data: { message_id, status: result.data.status as SendReceipt['status'] } }
      : result
  }

  /** 장면 안에서 한 말. 함께 있으므로 사람 속도 없이 바로 답이 온다. */
  async sendInVisit(text: string, message_id: string, place: string): Promise<Result<SendReceipt>> {
    const result = await this.call((client) => client.conversation(
      { type: 'input.submit', message_id, text, channel: 'visit', context: { place } }), 'input.receipt')
    return result.ok
      ? { ok: true, data: { message_id, status: result.data.status as SendReceipt['status'] } }
      : result
  }

  async page(limit: number, beforeAt?: string): Promise<Result<Page>> {
    const result = await this.call((client) => client.conversation(
      { type: 'history.page', limit, ...(beforeAt ? { before_at: beforeAt } : {}) }), 'history.page')
    if (!result.ok) return result
    let events = result.data.events as EngineEvent[]
    // 첫 화면에는 진행 중·실패한 턴도 필요하다. 그것은 SSE로 받은 최근 이벤트에 있다.
    if (!beforeAt) {
      const bySeq = new Map(events.map((event) => [event.seq, event]))
      for (const event of this.recent) {
        // 지운 원문은 되살리지 않는다. 지움 표식이 SSE로 오기 전에는 recent에 원본이 남아 있다.
        if (!bySeq.get(event.seq)?.redacted) bySeq.set(event.seq, event)
      }
      events = [...bySeq.values()].sort((a, b) => a.seq - b.seq)
    }
    return { ok: true, data: { events, has_more: result.data.has_more as boolean } }
  }

  /** 서재와 첫 실행의 엔진 제어 요청. 기대한 응답이 아니면 실패다. */
  control(request: Record<string, unknown>, expected: string): Promise<Result<Record<string, unknown>>> {
    return this.call((client) => client.control(request), expected)
  }

  /** 모두 지우기: 모든 캐릭터의 대화·기억과 사용 기록, 옮기기 백업까지 지운다. */
  wipeAll(): Promise<Result<Record<string, unknown>>> {
    return this.call((client) => client.roster({ type: 'shared.wipe', confirm: 'DELETE_ALL' }), 'shared.wiped')
  }

  metrics(): Promise<unknown> {
    return this.client?.metrics().catch(() => null) ?? Promise.resolve(null)
  }

  async retry(turnId: string, attempt: number): Promise<Result<null>> {
    return done(await this.call((client) =>
      client.conversation({ type: 'turn.retry', turn_id: turnId, failed_attempt: attempt }), 'turn.retry_accepted'))
  }

  /** 끼어들기(E17): 말한 곳까지만 남기고 생성을 멈춘다. */
  async interrupt(spoken: Spoken): Promise<Result<null>> {
    return done(await this.call((client) => client.conversation({ type: 'turn.cancel', turn_id: spoken.turnId,
      attempt: spoken.attempt, spoken: { message_index: spoken.messageIndex, chars: spoken.chars } }), 'cancel.receipt'))
  }

  async search(q: string): Promise<Result<SearchHit[]>> {
    const result = await this.call((client) => client.control({ type: 'history.search', q, limit: 50 }), 'history.search')
    return result.ok ? { ok: true, data: result.data.hits as SearchHit[] } : result
  }

  async remove(seq: number): Promise<Result<null>> {
    return done(await this.call((client) => client.control({ type: 'history.redact', seqs: [seq] }),
      'history.redact.receipt'))
  }

  seen(): void {
    this.store.update('conversation', { unread: 0 })
  }

  setAvailability(change: Partial<Availability>): void {
    const next = { ...this.availability, ...change }
    if (JSON.stringify(next) === JSON.stringify(this.availability)) return
    this.availability = next
    this.tellAvailability()
  }

  /** 인터넷이 돌아왔다. 일시 실패로 밀린 답을 바로 다시 시도하게 한다. */
  async networkRestored(): Promise<void> {
    await this.client?.control({ type: 'network.restored' }).catch(() => {})
  }

  close(): void {
    this.client = null
    this.port = null
    this.connection.disconnect()
  }

  private follow(status: Status): void {
    const { endpoint } = status
    this.store.update('engine', { phase: status.phase, detail: status.detail,
      ...(status.phase === 'ready' ? {} : { memoryReady: false }) })
    if (!endpoint) {
      this.close()
      this.store.update('conversation', { connected: false, typing: false })
      return
    }
    if (this.port !== endpoint.port) {
      this.port = endpoint.port
      this.client = new EngineClient(endpoint)
      this.connection.connect(this.client)
    }
    // ready 줄은 예열이 실패해도 온다. 실제 결과는 health가 말한다.
    if (status.phase === 'ready') {
      this.tellAvailability()
      this.client?.control({ type: 'presence.get' }).then(
        (response) => {
          if (response.type === 'presence') this.store.replace('presence', { current: response.presence as Presence | null })
        },
        () => {},
      )
      this.client?.health().then(
        (health) => this.store.update('engine', { memoryReady: health.memory_ready }),
        () => {},
      )
    }
  }

  private tellAvailability(): void {
    this.client?.control({ type: 'availability.set', ...this.availability }).catch(() => {})
  }

  private async call(
    run: (client: EngineClient) => Promise<Record<string, unknown>>, expected: string,
  ): Promise<Result<Record<string, unknown>>> {
    const name = () => this.store.current.app.characterName
    if (!this.client) return { ok: false, error: unavailable(name()) }
    try {
      const response = await run(this.client)
      if (response.type === expected) return { ok: true, data: response }
      return { ok: false, error: { code: 'engine_rejected', detail: String(response.code),
        retryable: false, userMessage: '지금은 처리할 수 없어요.', action: 'none' } }
    } catch {
      return { ok: false, error: unavailable(name()) }
    }
  }

  /** 따라잡기로 온 말은 지난 시각이어도 아직 알리지 않은 것이면 새 말이다. */
  private isNew(event: EngineEvent): boolean {
    const since = event.backfilled ? this.seenUntil() : this.liveSince
    return Date.parse(event.at) > since
  }

  private accept(events: EngineEvent[]): void {
    const erased = new Set(events.filter((event) => event.type === 'history.redacted').map((event) => event.target_seq))
    // 창에 남은 원본도 지운다. SSE는 고친 원본을 다시 보내지 않는다.
    this.recent = [...this.recent, ...events].slice(-RECENT_LIMIT).map((event) => (erased.has(event.seq)
      ? { ...event, text: undefined, messages: undefined, redacted: true }
      : event))
    let { typing, unread } = this.store.current.conversation
    const watching = this.outbox.watching?.() ?? true
    for (const event of events) {
      if (event.type === 'turn.started') typing = true
      if (event.type === 'reply.completed' || event.type === 'turn.failed') typing = false
      if ((event.type === 'reply.completed' || event.type === 'proactive.sent')
          && event.channel !== 'call' && event.channel !== 'visit' && !watching && this.isNew(event)) {
        unread += event.messages?.length ?? 1
      }
    }
    this.store.update('conversation', { lastSeq: this.connection.cursor, typing, unread })
    this.outbox.events(events)
  }
}

function done(result: Result<unknown>): Result<null> {
  return result.ok ? { ok: true, data: null } : result
}

function unavailable(name: string): AppError {
  return { code: 'engine_unavailable', retryable: true, userMessage: `${josa(name, '이/가')} 아직 준비 중이에요.`, action: 'retry' }
}
