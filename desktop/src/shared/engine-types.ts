/** 엔진 대화 계약 v1에서 데스크톱이 읽는 모양. 모르는 필드는 무시한다. */
export interface EngineEvent {
  seq: number
  type: string
  at: string
  text?: string
  message_id?: string
  turn_id?: string
  attempt?: number
  code?: string
  retryable?: boolean
  redacted?: boolean
  messages?: { message_id: string; index: number; text: string }[]
  channel?: string
  /** message.read */
  message_ids?: string[]
  reply_to?: string[]
  /** turn.failed의 원인(E5). */
  detail_code?: string
  /** turn.scheduled */
  read_at?: string
  not_before?: string
  /** history.redacted, reply.truncated */
  target_seq?: number
  message_index?: number
  chars?: number
  truncated?: boolean
  /** proactive.sent */
  trigger?: { id: string; kind: string }
  /** input.accepted의 화면 상황. 방문이면 place. */
  context?: { place?: string }
  /** 방문 중 서하의 말과 visit.* 사건의 장소. */
  place?: string
  session_id?: string
}

/** 서하가 지금 하는 일(세계 모델). SSE presence 프레임과 presence.get이 준다. */
export interface Presence {
  activity: string
  label: string
  place: string | null
  outfit: string | null
  busy: number
  awake: boolean
  props: string[]
  pose: string | null
}

export interface SearchHit {
  seq: number
  at: string
  snippet: string
  channel: string
}

export interface EventsPage {
  events: EngineEvent[]
  last_seq: number
}

export interface EngineDelta {
  turn_id: string
  attempt: number
  session_epoch: string
  messages: string[]
}

export interface EngineHealth {
  ok: boolean
  config_version: string
  memory_ready: boolean
  session_epoch: string | null
}
