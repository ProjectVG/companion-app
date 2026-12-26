/**
 * 캐릭터 한 명의 연결: 요청, SSE, 그 방의 상태. 캐릭터마다 하나씩 둔다(characters.md 7절).
 * 이어받기 위치와 초기화가 캐릭터마다 다르기 때문이다. electron에 기대지 않아 시험에서 그대로 쓴다.
 */
import type { Spoken } from '../../shared/call'
import type { EngineDelta, EngineEvent, Presence, SearchHit } from '../../shared/engine-types'
import type { AppError, Page, Result, SendReceipt } from '../../shared/ipc'
import { josa } from '../../shared/names'
import type { Room, RoomConversation } from '../../shared/rooms'
import { EngineClient } from '../clients/engine'
import { EventConnection, type SseOptions } from '../clients/sse'
import type { Status } from '../supervisor/process'

const RECENT_LIMIT = 300
/** 방 목록의 마지막 말이 되는 이벤트(엔진 roster.list와 같다). */
const SAID = new Set(['input.accepted', 'reply.completed', 'proactive.sent'])

/** 이 방의 상태를 읽고 쓴다. 상태의 원본은 main의 저장소다. */
export interface RoomSink {
  name(): string
  conversation(): RoomConversation
  setConversation(change: Partial<RoomConversation>): void
  setPresence(presence: Presence | null): void
  setLast(last: Room['last']): void
  setSendFailed(failed: boolean): void
  memoryReady(ready: boolean): void
  /** 여기까지 읽었다(ISO 시각). 비어 있으면 아직 아무것도 읽지 않았다. */
  readAt(): string
  read(at: string): void
}

export interface Outbox {
  events(events: EngineEvent[]): void
  delta(delta: EngineDelta): void
  /** 사용자가 이 방을 보고 있는가. 아니면 새 말을 안 읽음으로 센다. */
  watching?(): boolean
}

/** 엔진에 알리는 PC 상태(L6). */
export interface Availability {
  dnd: boolean
  locked: boolean
  fullscreen: boolean
  voice_ready: boolean
}

export const IDLE_AVAILABILITY: Availability = { dnd: false, locked: false, fullscreen: false, voice_ready: false }

export class EventHub {
  private client: EngineClient | null = null
  private port: number | null = null
  private recent: EngineEvent[] = []
  private availability = IDLE_AVAILABILITY
  /** 받은 캐릭터 말 중 가장 늦은 시각. 방을 열면 여기까지 읽은 것이다. */
  private latest = ''
  private last: (NonNullable<Room['last']> & { seq: number }) | null = null
  private readonly connection: EventConnection

  constructor(
    readonly characterId: string,
    private readonly sink: RoomSink,
    private readonly outbox: Outbox,
    options: SseOptions = {},
  ) {
    this.connection = new EventConnection({
      onEvents: (events) => this.accept(events),
      onDelta: (delta) => this.outbox.delta(delta),
      onPresence: (presence) => this.sink.setPresence(presence),
      onReset: () => {
        this.recent = []
        this.latest = ''
        this.last = null
        this.sink.setLast(null)
        this.sink.setConversation({ lastSeq: 0, typing: false, unread: 0 })
      },
      onConnection: (connected, epoch) => this.sink.setConversation(connected ? { connected, sessionEpoch: epoch } : { connected }),
    }, options)
  }

  async send(text: string, message_id: string, channel: 'messenger' | 'overlay' | 'call' = 'messenger',
    context?: Record<string, unknown>, photoIds?: string[]): Promise<Result<SendReceipt>> {
    const result = await this.call((client) => client.conversation(
      { type: 'input.submit', message_id, text, channel, ...(context ? { context } : {}),
        ...(photoIds ? { images: photoIds.map((id) => ({ id })) } : {}) }), 'input.receipt')
    this.sink.setSendFailed(!result.ok)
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

  /** 서랍과 설정의 엔진 제어 요청. 기대한 응답이 아니면 실패다. */
  control(request: Record<string, unknown>, expected: string): Promise<Result<Record<string, unknown>>> {
    return this.call((client) => client.control(request), expected)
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

  /** 이 방을 봤다. */
  seen(): void {
    if (this.latest > this.sink.readAt()) this.sink.read(this.latest)
    this.sink.setConversation({ unread: 0 })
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
    this.sink.setConversation({ connected: false, typing: false })
  }

  /** 관리 실행의 상태를 따라간다. */
  follow(status: Status): void {
    const { endpoint } = status
    if (!endpoint) return this.close()
    if (this.port !== endpoint.port) {
      this.port = endpoint.port
      this.client = new EngineClient(endpoint, this.characterId)
      this.connection.connect(this.client)
    }
    // ready 줄은 예열이 실패해도 온다. 실제 결과는 health가 말한다.
    if (status.phase === 'ready') {
      this.tellAvailability()
      this.client?.control({ type: 'presence.get' }).then(
        (response) => {
          if (response.type === 'presence') this.sink.setPresence(response.presence as Presence | null)
        },
        () => {},
      )
      this.client?.health().then((health) => this.sink.memoryReady(health.memory_ready), () => {})
    }
  }

  private tellAvailability(): void {
    this.client?.control({ type: 'availability.set', ...this.availability }).catch(() => {})
  }

  private async call(
    run: (client: EngineClient) => Promise<Record<string, unknown>>, expected: string,
  ): Promise<Result<Record<string, unknown>>> {
    if (!this.client) return { ok: false, error: unavailable(this.sink.name()) }
    try {
      const response = await run(this.client)
      if (response.type === expected) return { ok: true, data: response }
      return { ok: false, error: { code: 'engine_rejected', detail: String(response.code),
        retryable: false, userMessage: '요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요.', action: 'none' } }
    } catch {
      return { ok: false, error: unavailable(this.sink.name()) }
    }
  }

  private accept(events: EngineEvent[]): void {
    const erased = new Set(events.filter((event) => event.type === 'history.redacted').map((event) => event.target_seq))
    // 창에 남은 원본도 지운다. SSE는 고친 원본을 다시 보내지 않는다.
    this.recent = [...this.recent, ...events].slice(-RECENT_LIMIT).map((event) => (erased.has(event.seq)
      ? { ...event, text: undefined, messages: undefined, images: undefined, redacted: true }
      : event))
    let { typing, unread } = this.sink.conversation()
    const watching = this.outbox.watching?.() ?? true
    let read = ''
    for (const event of events) {
      if (event.type === 'turn.started') typing = true
      if (event.type === 'reply.completed' || event.type === 'turn.failed') typing = false
      if ((event.type === 'reply.completed' || event.type === 'proactive.sent')
          && event.channel !== 'call' && event.channel !== 'visit') {
        if (event.at > this.latest) this.latest = event.at
        // 읽은 시각 뒤의 말만 센다. 그래서 다시 켜도 안 읽은 수가 남는다.
        if (Date.parse(event.at) <= (Date.parse(this.sink.readAt()) || 0)) continue
        if (watching) read = event.at > read ? event.at : read
        else unread += event.messages?.length ?? 1
      }
    }
    if (read) this.sink.read(read)
    this.sink.setConversation({ lastSeq: this.connection.cursor, typing, unread })
    this.trackLast(events, erased)
    this.outbox.events(events)
  }

  private trackLast(events: EngineEvent[], erased: ReadonlySet<number | undefined>): void {
    // 글 없이 사진만 보낸 말은 "사진"이다(엔진 roster.list와 같다).
    const textOf = (event: EngineEvent) => event.text || (event.images?.length ? '사진' : '')
    const said = (event: EngineEvent) => SAID.has(event.type) && !event.redacted && !!textOf(event)
    const take = (event: EngineEvent) => {
      if (said(event) && (!this.last || Date.parse(event.at) >= Date.parse(this.last.at))) {
        this.last = { at: event.at, text: textOf(event), seq: event.seq }
      }
    }
    // 마지막 말을 지웠으면 남은 것에서 다시 고른다.
    if (this.last && erased.has(this.last.seq)) {
      this.last = null
      this.recent.forEach(take)
      if (!this.last) this.sink.setLast(null)
    } else {
      events.forEach(take)
    }
    const last = this.last as { at: string; text: string } | null
    if (last) this.sink.setLast({ at: last.at, text: last.text })
  }
}

function done(result: Result<unknown>): Result<null> {
  return result.ok ? { ok: true, data: null } : result
}

function unavailable(name: string): AppError {
  return { code: 'engine_unavailable', retryable: true, userMessage: `${josa(name, '이/가')} 아직 준비 중이에요. 잠시 후 다시 시도해 주세요.`, action: 'retry' }
}
