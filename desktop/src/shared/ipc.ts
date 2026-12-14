/** main ↔ renderer 계약의 유일한 원본. 채널 이름은 `영역:동작`. */
import type { EngineDelta, EngineEvent, Presence, SearchHit } from './engine-types'

export const CHANNEL = {
  stateSnapshot: 'state:snapshot',
  statePatch: 'state:patch',
  convSend: 'conv:send',
  convPage: 'conv:page',
  convRetry: 'conv:retry',
  convSearch: 'conv:search',
  convDelete: 'conv:delete',
  convDraft: 'conv:draft',
  convSeen: 'conv:seen',
  convEvents: 'conv:events',
  convDelta: 'conv:delta',
  modelsPrepare: 'models:prepare',
  modelsCancel: 'models:cancel',
  overlayConfig: 'overlay:config',
  overlaySetIgnoreMouse: 'overlay:setIgnoreMouse',
} as const

export type WindowKind = 'app' | 'overlay' | 'call' | 'ringing'

export type EnginePhase = 'stopped' | 'starting' | 'warming' | 'ready' | 'crashed' | 'stopping' | 'failed'

/** 검색 모델 준비 상태. download의 done·total은 바이트, convert는 모델 순번이다. */
export interface ModelsState {
  phase: 'missing' | 'preparing' | 'ready' | 'failed'
  stage?: 'download' | 'convert'
  done?: number
  total?: number
  /** 실패 원인: not_cached | network | disk_full | missing_packages | spawn_failed | failed */
  code?: string
}

export interface MainState {
  models: ModelsState
  engine: { phase: EnginePhase; detail?: string; memoryReady: boolean; sessionEpoch: string | null }
  /** unread는 창을 보지 않는 동안 온 서하의 말 수. */
  conversation: { lastSeq: number; connected: boolean; typing: boolean; unread: number }
  presence: { current: Presence | null }
}

export interface Snapshot {
  rev: number
  state: MainState
}

/** RFC 6902. R0는 최상위 키 replace만 쓴다. */
export interface Patch {
  rev: number
  ops: { op: 'replace'; path: `/${keyof MainState}`; value: unknown }[]
}

export type AppErrorCode = 'engine_unavailable' | 'engine_rejected' | 'internal'

export interface AppError {
  code: AppErrorCode
  detail?: string
  retryable: boolean
  userMessage: string
  action?: 'retry' | 'openDataFolder' | 'none'
}

export type Result<T> = { ok: true; data: T } | { ok: false; error: AppError }

export interface SendReceipt {
  message_id: string
  status: 'accepted' | 'duplicate'
}

export interface Page {
  events: EngineEvent[]
  has_more: boolean
}

export interface OverlayConfig {
  /** pack://pack/... 형태의 model3.json 주소. 시험 모델이 없으면 null. */
  modelUrl: string | null
}

type Unsubscribe = () => void

export interface StateApi {
  snapshot(): Promise<Result<Snapshot>>
  onPatch(listener: (patch: Patch) => void): Unsubscribe
}

export interface ConvApi {
  /** 다시 보내기는 같은 messageId를 써서 두 번 저장되지 않게 한다. */
  send(text: string, messageId: string): Promise<Result<SendReceipt>>
  /** beforeAt이 없으면 최근 말과 진행 중인 턴의 이벤트. */
  page(limit: number, beforeAt?: string): Promise<Result<Page>>
  /** 실패한 답을 다시 만든다. */
  retry(turnId: string, attempt: number): Promise<Result<null>>
  search(query: string): Promise<Result<SearchHit[]>>
  /** 말의 원문을 지운다. 되돌릴 수 없다. */
  remove(seq: number): Promise<Result<null>>
  /** 인자가 없으면 저장해 둔 입력을 돌려준다. */
  draft(text?: string): Promise<Result<string>>
  /** 화면을 보고 있으니 안 읽음 수를 지운다. */
  seen(): Promise<Result<null>>
  onEvents(listener: (events: EngineEvent[]) => void): Unsubscribe
  onDelta(listener: (delta: EngineDelta) => void): Unsubscribe
}

export interface ModelsApi {
  prepare(): Promise<Result<null>>
  cancel(): Promise<Result<null>>
}

export interface OverlayApi {
  config(): Promise<Result<OverlayConfig>>
  setIgnoreMouse(ignore: boolean): Promise<Result<null>>
}

/** 창마다 필요한 영역만 노출한다. */
export interface CompanionApi {
  state: StateApi
  conv?: ConvApi
  models?: ModelsApi
  overlay?: OverlayApi
}
