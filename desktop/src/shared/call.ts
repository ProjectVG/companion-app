/** 통화의 main ↔ renderer 계약(screens.md 3절). */

export interface CallPrefs {
  /** 빈 값이면 Windows 기본 마이크. */
  micId: string
  /** 헤드폰이면 서하가 말하는 중에도 그대로 듣는다. */
  headphones: boolean
  /** open: 듣는 중, ptt: 스페이스를 누르고 말하기 */
  talkMode: 'open' | 'ptt'
  subtitles: boolean
  ringSound: boolean
}

/** 지금 통화할 수 없는 이유. 빈 값이면 할 수 있다. */
export type CallBlock = '' | 'voice_off' | 'loading' | 'vram' | 'stt_missing' | 'failed'

export interface CallState {
  phase: 'idle' | 'ringing' | 'active'
  sessionId: string
  video: boolean
  direction: 'in' | 'out'
  /** 통화가 시작된 시각(ISO). */
  startedAt: string
  blocked: CallBlock
  prefs: CallPrefs
}

export const IDLE_CALL: CallState = {
  phase: 'idle', sessionId: '', video: false, direction: 'out', startedAt: '', blocked: 'voice_off',
  prefs: { micId: '', headphones: false, talkMode: 'open', subtitles: true, ringSound: true },
}

export const CALL_BLOCK_TEXT: Record<Exclude<CallBlock, ''>, string> = {
  voice_off: '통화는 목소리 기능이 켜져 있어야 해요',
  loading: '목소리를 준비하고 있어요. 잠시 뒤에 다시 걸어 주세요',
  vram: '그래픽 메모리가 부족해 지금은 통화할 수 없어요',
  stt_missing: '통화에 쓸 듣기 모델 폴더를 설정에서 골라 주세요',
  failed: '목소리 기능을 켜지 못했어요',
}

/** 통화 탭의 한 줄(엔진 call.list). */
export interface CallEntry {
  session_id: string
  at: string
  status: 'active' | 'ended' | 'missed' | 'declined'
  video: boolean
  direction: 'in' | 'out'
  duration_s: number
  /** 그 통화에서 처음 오간 말. 없으면 null. */
  first_seq: number | null
  first_at?: string
}

export interface ListenFlags {
  speaking: boolean
  headphones: boolean
  ptt: boolean
  end: boolean
}

export type Heard = { type: 'vad'; state: 'start' | 'end' } | { type: 'final'; text: string; ms: number }

/** 끼어들기: 이 답의 message_index번째 메시지 앞 chars글자까지만 말했다(E17). */
export interface Spoken {
  turnId: string
  attempt: number
  messageIndex: number
  chars: number
}
