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
