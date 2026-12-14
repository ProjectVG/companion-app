/** 엔진 관리 실행 → SSE → 상태 저장소 → 창 배포를 잇는다. electron에 기대지 않아 시험에서 그대로 쓴다. */
import { randomUUID } from 'node:crypto'
import type { EngineDelta, EngineEvent } from '../../shared/engine-types'
import type { AppError, Page, Result, SendReceipt } from '../../shared/ipc'
import { EngineClient } from '../clients/engine'
import { EventConnection, type SseOptions } from '../clients/sse'
import type { Store } from '../state/store'
import type { ProcessSupervisor, Status } from '../supervisor/process'

const RECENT_LIMIT = 300

export interface Outbox {
  events(events: EngineEvent[]): void
  delta(delta: EngineDelta): void
}

export class EventHub {
  private client: EngineClient | null = null
  private port: number | null = null
  private recent: EngineEvent[] = []
  private readonly connection: EventConnection

  constructor(
    supervisor: ProcessSupervisor,
    private readonly store: Store,
    private readonly outbox: Outbox,
    options: SseOptions = {},
  ) {
    this.connection = new EventConnection({
      onEvents: (events) => this.accept(events),
      onDelta: (delta) => this.outbox.delta(delta),
      onReset: () => {
        this.recent = []
        this.store.update('conversation', { lastSeq: 0, typing: false })
      },
      onConnection: (connected, epoch) => {
        this.store.update('conversation', { connected })
        if (connected) this.store.update('engine', { sessionEpoch: epoch })
      },
    }, options)
    supervisor.on('status', (status) => this.follow(status))
  }

  async send(text: string): Promise<Result<SendReceipt>> {
    if (!this.client) return { ok: false, error: unavailable() }
    const message_id = randomUUID()
    try {
      const response = await this.client.conversation({ type: 'input.submit', message_id, text })
      if (response.type !== 'input.receipt') {
        return { ok: false, error: { code: 'engine_rejected', detail: String(response.code),
          retryable: false, userMessage: '메시지를 보낼 수 없어요.', action: 'none' } }
      }
      return { ok: true, data: { message_id, status: response.status as SendReceipt['status'] } }
    } catch {
      return { ok: false, error: unavailable() }
    }
  }

  /** R0: 엔진에 history.page(E15)가 생기기 전까지 main이 받은 최근 이벤트만 돌려준다. */
  page(limit: number): Page {
    return { events: this.recent.slice(-limit), has_more: this.recent.length > limit }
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
      this.client?.health().then(
        (health) => this.store.update('engine', { memoryReady: health.memory_ready }),
        () => {},
      )
    }
  }

  private accept(events: EngineEvent[]): void {
    this.recent = [...this.recent, ...events].slice(-RECENT_LIMIT)
    let typing = this.store.current.conversation.typing
    for (const event of events) {
      if (event.type === 'turn.started') typing = true
      if (event.type === 'reply.completed' || event.type === 'turn.failed') typing = false
    }
    this.store.update('conversation', { lastSeq: this.connection.cursor, typing })
    this.outbox.events(events)
  }
}

function unavailable(): AppError {
  return { code: 'engine_unavailable', retryable: true, userMessage: '서하가 아직 준비 중이에요.', action: 'retry' }
}
