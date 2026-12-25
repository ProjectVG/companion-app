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
export type CallBlock = '' | 'voice_off' | 'loading' | 'vram' | 'stt_missing' | 'key_missing' | 'failed' | 'busy'

export interface CallState {
  phase: 'idle' | 'ringing' | 'active'
  /** 누구와의 통화인가. 통화는 앱 전체에서 하나다. */
  roomId: string
  sessionId: string
  video: boolean
  direction: 'in' | 'out'
  /** 통화가 시작된 시각(ISO). */
  startedAt: string
  blocked: CallBlock
  prefs: CallPrefs
}

export const IDLE_CALL: CallState = {
  phase: 'idle', roomId: '', sessionId: '', video: false, direction: 'out', startedAt: '', blocked: 'voice_off',
  prefs: { micId: '', headphones: false, talkMode: 'open', subtitles: true, ringSound: true },
}

export const CALL_BLOCK_TEXT: Record<Exclude<CallBlock, ''>, string> = {
  voice_off: '통화는 목소리 기능이 켜져 있어야 해요',
  loading: '목소리를 준비하고 있어요. 잠시 뒤에 다시 걸어 주세요',
  vram: '그래픽 메모리가 부족해 지금은 통화할 수 없어요',
  stt_missing: '통화에 쓸 듣기 모델 폴더를 설정에서 골라 주세요',
  key_missing: '통화에서 OpenAI 듣기를 쓰려면 설정에 API 키를 넣어 주세요',
  failed: '목소리 기능을 켜지 못했어요',
  busy: '지금 다른 친구와 통화 중이에요. 끊고 다시 걸어 주세요',
}

/** 통화 중(벨이 울리는 중 포함)인 방인가. 그 친구는 지우거나 새로 시작하지 않는다. */
export const inCall = (call: CallState, roomId: string): boolean => call.phase !== 'idle' && call.roomId === roomId

/** 통화 탭의 한 줄(엔진 call.list). */
export interface CallEntry {
  /** 누구와의 통화였는가. */
  roomId: string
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

/** 통화 탭의 목록. 통화 기록은 캐릭터마다 있어 일부만 읽을 수 있다. */
export interface CallList {
  /** 최근 것부터. */
  calls: CallEntry[]
  /** 기록을 읽지 못한 방. */
  unread: string[]
}

export interface ListenFlags {
  speaking: boolean
  headphones: boolean
  ptt: boolean
  end: boolean
}

export type Heard =
  | { type: 'vad'; state: 'start' | 'end' }
  /** error가 있으면 알아듣지 못했다. */
  | { type: 'final'; text: string; ms: number; error?: HeardError }
  /** 아직 받아 적는 중이다. 빈 pcm으로 다시 묻는다. */
  | { type: 'pending' }

/** key·limit·network·empty·failed. 키와 말한 내용은 담지 않는다. */
export type HeardError = 'key' | 'limit' | 'network' | 'empty' | 'failed'

export const HEARD_ERROR_TEXT: Record<HeardError, string> = {
  key: 'OpenAI 키가 맞지 않아 알아듣지 못했어요. 설정에서 키를 확인해 주세요.',
  limit: 'OpenAI 사용 한도를 넘어 알아듣지 못했어요.',
  network: '연결이 끊겨 알아듣지 못했어요. 다시 말해 주세요.',
  empty: '잘 못 들었어요. 다시 말해 주세요.',
  failed: '방금 말은 알아듣지 못했어요. 다시 말해 주세요.',
}

/** 끼어들기: 이 답의 message_index번째 메시지 앞 chars글자까지만 말했다(E17). */
export interface Spoken {
  turnId: string
  attempt: number
  messageIndex: number
  chars: number
}
