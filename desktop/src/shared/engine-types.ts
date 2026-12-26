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
  /** <kind>.started·ended(L9) */
  session_id?: string
  attachments?: { type: string; photo_id: string }[]
  /** 사용자가 보낸 사진(input.accepted)과 뒤에 붙는 설명(image.described, target_seq가 그 입력). */
  images?: { id: string; description?: string }[]
  /** 꺼져 있던 동안의 말을 그때 시각으로 남긴 것. */
  backfilled?: boolean
  /** call.ringing·started·ended */
  video?: boolean
  duration_s?: number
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
  /** 서하의 감정 키 → 세기(0..1). */
  mood?: Record<string, number>
  weather: { sky: string; temp_c: number } | null
}

const SKIES: Record<string, string> = { clear: '맑음', cloudy: '흐림', rain: '비', snow: '눈' }

/** 머리글·트레이에 보이는 "가게 보는 중 · 비". */
export function presenceLine(presence: Presence | null): string {
  if (!presence) return ''
  const sky = presence.weather ? SKIES[presence.weather.sky] : undefined
  return sky ? `${presence.label} · ${sky}` : presence.label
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
  channel?: string
}

export interface EngineHealth {
  ok: boolean
  config_version: string
  memory_ready: boolean
  session_epoch: string | null
}
