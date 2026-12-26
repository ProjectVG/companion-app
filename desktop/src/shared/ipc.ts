/** main ↔ renderer 계약의 유일한 원본. 채널 이름은 `영역:동작`. */
import type { CharacterLines } from './lines'
import type { CallPrefs, CallState, Heard, CallList, ListenFlags, Spoken } from './call'
import type { EngineDelta, EngineEvent, SearchHit } from './engine-types'
import type { VisitApi } from './visit'
import type { Room, RoomsRequest, RoomsResults } from './rooms'
import type { ImageUsage, PortraitRequest, PortraitResults } from './portrait'
import type { PhotoUpload } from './photo'
import type { Features } from './features'
import type { FeedRequest, FeedResults } from './feed'
import type { AvatarMap } from './pack-schema'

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
  engineRestart: 'engine:restart',
  rooms: 'rooms:request',
  convEvents: 'conv:events',
  convDelta: 'conv:delta',
  study: 'study:request',
  modelsPrepare: 'models:prepare',
  modelsCancel: 'models:cancel',
  overlayConfig: 'overlay:config',
  overlaySetIgnoreMouse: 'overlay:setIgnoreMouse',
  visit: 'visit:request',
  feed: 'feed:request',
  overlayToggle: 'overlay:toggle',
  overlayHide: 'overlay:hide',
  overlayDrag: 'overlay:drag',
  overlayScale: 'overlay:scale',
  overlayMenu: 'overlay:menu',
  overlayInput: 'overlay:input',
  overlayOpenApp: 'overlay:openApp',
  overlayCursor: 'overlay:cursor',
  voiceSay: 'voice:say',
  voiceStop: 'voice:stop',
  audioChunk: 'audio:chunk',
  audioEnd: 'audio:end',
  callDial: 'call:dial',
  callAnswer: 'call:answer',
  callHangup: 'call:hangup',
  callListen: 'call:listen',
  callInterrupt: 'call:interrupt',
  callPrefs: 'call:prefs',
  callList: 'call:list',
  voiceDictate: 'voice:dictate',
  portrait: 'portrait:request',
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

/** 화면이 아는 앱 설정. 키 자체는 넘기지 않는다. */
export interface AppInfo {
  /** 앱 이름과 캐릭터 이름(둘 다 채워진 값). */
  appName: string
  characterName: string
  /** 앱이 바로 쓰는 캐릭터의 문장. 이름 표식은 화면에서 채운다. */
  lines: CharacterLines
  onboarded: boolean
  hasKey: boolean
  model: string
  /** 연결된 AI가 있어 사진을 보낼 수 있다. */
  photos: boolean
  notificationPreview: boolean
  /** 친구를 추가하면 프로필 이미지를 AI로 만든다. */
  autoPortrait: boolean
  /** 이번 달 만든 이미지. */
  imageUsage: ImageUsage
  doNotDisturb: boolean
  theme: 'system' | 'light' | 'dark'
  version: string
  /** 알림을 누를 때마다 늘어난다. 메시지 화면으로 옮긴다. */
  openChat: number
  /** openChat을 늘린 알림의 방. 여러 방이거나 지운 친구면 비어 있다(채팅 목록을 연다). */
  openRoom: string
  /** 서하의 새 글을 PC 알림으로도 알린다(기본 끔). */
  feedNotification: boolean
  voiceEnabled: boolean
  voicePython: string
  voiceExtraPath: string
  voiceModelDir: string
  voiceSpeaker: string
  sttEngine: 'openai' | 'local'
  sttModelDir: string
  sttComputeType: 'int8_float16' | 'float16'
}

export interface VoiceState {
  /** off: 꺼 둠(detail idle은 한동안 쓰지 않아 내림), unconfigured: 파이썬·모델 미설정 */
  phase: 'off' | 'unconfigured' | 'loading' | 'ready' | 'failed'
  /** failed의 원인: vram_low | load_failed | start_timeout | spawn_failed | exit_N */
  detail?: string
  /** full: 통화까지 가능한 그래픽 메모리, voice: 목소리만 */
  tier?: 'full' | 'voice' | 'off'
  /** 듣기(STT)까지 올라와 있다. */
  listen?: boolean
}

export interface OverlayState {
  open: boolean
  /** 전체 화면·잠금·방해 금지로 잠시 내려가 있다. */
  suppressed: boolean
  /** 기본 앱 대화 화면이 앞에 있으면 말풍선 대신 말하는 동작만 한다. */
  appWatching: boolean
  /** 돌려보내는 중: 인사하고 내려간다. visit는 가게로 간 경우. */
  leaving: '' | 'bye' | 'visit'
  /** 첫 호출에만 늘어난다. "왔어" */
  greet: number
  /** 단축키·메뉴로 입력칸을 여닫을 때마다 늘어난다. */
  inputRequest: number
  activity: 'idle' | 'focus' | 'rest'
  activityEndsAt: string | null
  /** 감정 키(없으면 neutral). 팩의 mood_map이 표정으로 바꾼다. */
  mood: string
  scale: number
  alwaysOnTop: boolean
  /** auto면 일과의 옷 */
  outfit: string
  volume: number
  speed: number
  /** 앉은 자리: 창 가장자리(window), 작업 표시줄 위(taskbar), 앉은 창이 사라져 내려앉는 중(falling). */
  perch: 'none' | 'window' | 'taskbar' | 'falling'
  /** 구석에 숨어 있으면 어느 쪽 가장자리인가. */
  dock: '' | 'left' | 'right'
  /** 숨은 채 커서가 다가와 얼굴을 내밀고 있다. */
  peek: boolean
}

export interface PackState {
  status: 'none' | 'ok' | 'invalid'
  dir: string
  name?: string
  version?: string
  rights?: string
  /** invalid의 원인(character-pack.md 5절) */
  detail?: string
  hasVoice?: boolean
  /** 팩 사진(id → 주소). 팩이 없으면 비어 있다. */
  photos: Record<string, PackPhoto>
  outfits?: string[]
  /** 팩이 바뀌면 늘어난다. 오버레이가 다시 읽는다. */
  rev: number
}

/** 엔진이 가진 대화 설정(settings.get). */
export interface EngineSettings {
  proactive: { enabled: boolean; max_per_day: number; quiet_start: string; quiet_end: string }
  usage: { daily_call_limit: number }
  world: { reply_pace: 'realistic' | 'fast' }
  calls: { enabled: boolean; from: string; to: string; video: boolean }
  /** name은 실제로 쓰는 이름. former는 예전 이름이며 요청으로는 못 바꾼다. */
  character: { name: string; former: string[] }
}

export type MemoryKind = 'fact' | 'preference' | 'relationship' | 'promise' | 'instruction' | 'episode' | 'event'

export interface Memory {
  id: string
  text: string
  kind: string
  /** 검색 모델이 없을 때의 저장소는 kind가 아니라 여기에 직접 적은 종류를 둔다. */
  category?: string | null
  /** active | archived | superseded */
  status: string
  superseded?: boolean
  source_seqs: number[]
  /** char_self면 서하 자신에게 있었던 일이다. */
  evidence?: string
}

export interface DeletePreview {
  memory_id: string
  source_seqs: number[]
  derived_reply_seqs: number[]
  sibling_memory_ids: string[]
}

export interface Day {
  date: string
  messages: number
  calls: number
  visits: number
}

export type ModelCheckResult = 'ok' | 'auth_failed' | 'model_not_found' | 'network' | 'failed'

/** 서재와 첫 실행의 요청. op마다 돌려주는 값이 정해져 있다. */
export type StudyRequest =
  | { op: 'memory.list'; roomId: string }
  | { op: 'memory.add'; roomId: string; text: string; kind: MemoryKind }
  | { op: 'memory.correct'; roomId: string; memoryId: string; text: string }
  | { op: 'memory.archive' | 'memory.restore' | 'memory.deletePreview'; roomId: string; memoryId: string }
  | { op: 'memory.delete'; roomId: string; memoryId: string; redactSources: boolean }
  | { op: 'history.days'; roomId: string }
  | { op: 'engine.settings'; roomId: string }
  | { op: 'engine.update'; roomId: string; changes: Partial<{ [K in Exclude<keyof EngineSettings, 'character'>]: Partial<EngineSettings[K]> }
      & { character: { name: string | null } }> }
  | { op: 'app.update'; changes: Partial<Pick<AppInfo, 'onboarded' | 'autoPortrait' | 'notificationPreview' | 'doNotDisturb' | 'theme' | 'model' | 'feedNotification'
      | 'voiceEnabled' | 'voiceSpeaker' | 'sttEngine' | 'sttComputeType'> & { voiceVolume: number; voiceSpeed: number; overlayScale: number; overlayOnTop: boolean; overlayOutfit: string
      /** null이면 기본 이름 */
      appName: string | null }> }
  | { op: 'key.save'; key: string }
  | { op: 'key.clear' }
  | { op: 'model.check' }
  /** 방을 주면 그 캐릭터만, 없으면 모두. */
  | { op: 'data.export'; roomId?: string }
  | { op: 'data.wipe'; clearKey: boolean }
  | { op: 'diagnostics.export' }
  | { op: 'folder.open' }
  | { op: 'releases.open' }
  | { op: 'pack.choose' | 'pack.clear' | 'voice.choosePython' | 'voice.chooseExtra' | 'voice.chooseModel'
      | 'voice.chooseStt' }

export interface StudyResults {
  'memory.list': Memory[]
  'memory.add': Memory
  'memory.correct': Memory
  'memory.archive': null
  'memory.restore': null
  'memory.deletePreview': DeletePreview
  'memory.delete': null
  'history.days': Day[]
  'engine.settings': EngineSettings
  'engine.update': EngineSettings
  'app.update': null
  'key.save': null
  'key.clear': null
  'model.check': ModelCheckResult
  /** 저장하지 않고 닫으면 false. */
  'data.export': boolean
  'data.wipe': null
  'diagnostics.export': boolean
  'folder.open': null
  'releases.open': null
  'pack.choose': null
  'pack.clear': null
  'voice.choosePython': null
  'voice.chooseExtra': null
  'voice.chooseModel': null
  'voice.chooseStt': null
}

export interface StudyApi {
  request<R extends StudyRequest>(request: R): Promise<Result<StudyResults[R['op']]>>
}

export interface MainState {
  features: Features
  app: AppInfo
  models: ModelsState
  engine: { phase: EnginePhase; detail?: string; memoryReady: boolean }
  /** 방 번호 → 방. 대화·지금 하는 일·이름은 방마다 다르다. */
  rooms: Record<string, Room>
  /** 마지막에 보던 방. 친구가 없으면 비어 있다. */
  activeRoom: string
  /** unseen은 안 본 새 글, unlockSeen은 개인 계정이 열렸다는 띠를 닫았는가. */
  feed: { unseen: boolean; unlockSeen: boolean }
  voice: VoiceState
  overlay: OverlayState
  pack: PackState
  call: CallState
}

export interface PackPhoto {
  url: string
  desc: string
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
  /** pack://pack/... 형태의 model3.json 주소. 팩이 없으면 null. */
  modelUrl: string | null
  avatarMap: AvatarMap | null
}

type Unsubscribe = () => void

export interface StateApi {
  snapshot(): Promise<Result<Snapshot>>
  onPatch(listener: (patch: Patch) => void): Unsubscribe
}

export interface ConvApi {
  /** 다시 보내기는 같은 messageId를 써서 두 번 저장되지 않게 한다. */
  send(roomId: string, text: string, messageId: string, channel?: 'overlay' | 'call',
    photos?: PhotoUpload[]): Promise<Result<SendReceipt>>
  /** beforeAt이 없으면 최근 말과 진행 중인 턴의 이벤트. */
  page(roomId: string, limit: number, beforeAt?: string): Promise<Result<Page>>
  /** 실패한 답을 다시 만든다. */
  retry(roomId: string, turnId: string, attempt: number): Promise<Result<null>>
  search(roomId: string, query: string): Promise<Result<SearchHit[]>>
  /** 말의 원문을 지운다. 되돌릴 수 없다. */
  remove(roomId: string, seq: number): Promise<Result<null>>
  /** text가 없으면 그 방에 저장해 둔 입력을 돌려준다. */
  draft(roomId: string, text?: string): Promise<Result<string>>
  /** 지금 화면에 보이는 방(없으면 null). 창이 앞에 있으면 그 방의 안 읽음을 지운다. */
  seen(roomId: string | null): Promise<Result<null>>
  onEvents(listener: (events: EngineEvent[], roomId: string) => void): Unsubscribe
  onDelta(listener: (delta: EngineDelta, roomId: string) => void): Unsubscribe
}

export interface RoomsApi {
  request<R extends RoomsRequest>(request: R): Promise<Result<RoomsResults[R['op']]>>
}

export interface PortraitApi {
  request<R extends PortraitRequest>(request: R): Promise<Result<PortraitResults[R['op']]>>
}

export interface ModelsApi {
  /** 시작에 실패한 엔진을 다시 띄운다. */
  restartEngine(): Promise<Result<null>>
  prepare(): Promise<Result<null>>
  cancel(): Promise<Result<null>>
}

export interface OverlayApi {
  config(): Promise<Result<OverlayConfig>>
  setIgnoreMouse(ignore: boolean): Promise<Result<null>>
  /** 부르기/돌려보내기. */
  toggle(): Promise<Result<null>>
  /** 인사 없이 바로 숨긴다. */
  hide(): Promise<Result<null>>
  drag(phase: 'start' | 'move' | 'end'): Promise<Result<null>>
  setScale(scale: number): Promise<Result<null>>
  menu(): Promise<Result<null>>
  /** 입력칸이 열리면 창이 포커스를 받고, 닫히면 원래 창에 돌려준다. */
  input(open: boolean): Promise<Result<null>>
  openApp(): Promise<Result<null>>
  /** 메인이 낮은 빈도로 읽은 커서 위치(창 기준 DIP). 창 밖에서도 온다. */
  onCursor(listener: (cursor: OverlayCursor) => void): Unsubscribe
}

/** 오버레이 창 왼쪽 위를 원점으로 한 커서. idleMs는 커서가 멈춘 지 얼마나 됐나. */
export interface OverlayCursor {
  x: number
  y: number
  idleMs: number
}

export interface AudioChunk {
  streamId: string
  /** PCM16LE 24kHz mono */
  pcm: Uint8Array
}

export interface AudioEnd {
  streamId: string
  truncated: boolean
  error?: string
}

export interface VoiceApi {
  say(streamId: string, text: string): Promise<Result<null>>
  stop(): Promise<Result<null>>
  /** 누르고 말하기(오버레이). end면 그때까지를 받아 적는다. */
  dictate(pcm: Uint8Array, end: boolean): Promise<Result<Heard[]>>
  onChunk(listener: (chunk: AudioChunk) => void): Unsubscribe
  onEnd(listener: (end: AudioEnd) => void): Unsubscribe
}

export interface CallApi {
  dial(roomId: string, video: boolean): Promise<Result<null>>
  answer(accept: boolean): Promise<Result<null>>
  hangup(): Promise<Result<null>>
  /** 16kHz PCM16 조각. 앞 조각의 결과를 받은 뒤에 다음을 보낸다. */
  listen(pcm: Uint8Array, flags: ListenFlags): Promise<Result<Heard[]>>
  interrupt(spoken: Spoken): Promise<Result<null>>
  prefs(change: Partial<CallPrefs>): Promise<Result<null>>
  /** 통화 창의 캐릭터. */
  config(): Promise<Result<OverlayConfig>>
  /** 통화 탭의 목록. 하나도 읽지 못하면 실패다. */
  list(): Promise<Result<CallList>>
}

export interface FeedApi {
  request<R extends FeedRequest>(request: R): Promise<Result<FeedResults[R['op']]>>
}

/** 창마다 필요한 영역만 노출한다. */
export interface CompanionApi {
  state: StateApi
  conv?: ConvApi
  rooms?: RoomsApi
  portrait?: PortraitApi
  models?: ModelsApi
  study?: StudyApi
  overlay?: OverlayApi
  visit?: VisitApi
  feed?: FeedApi
  voice?: VoiceApi
  call?: CallApi
}
