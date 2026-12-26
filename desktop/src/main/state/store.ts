/** main 상태의 단일 원본. 바뀐 최상위 키만 JSON Patch로 알린다. */
import { DEFAULT_FEATURES } from '../../shared/features'
import { IDLE_CALL } from '../../shared/call'
import { EMPTY_LINES } from '../../shared/lines'
import { DEFAULT_APP_NAME } from '../../shared/names'
import type { MainState, Patch, Snapshot } from '../../shared/ipc'

export const initialState = (): MainState => ({
  features: DEFAULT_FEATURES,
  app: { appName: DEFAULT_APP_NAME, characterName: '', lines: EMPTY_LINES, onboarded: false, hasKey: false, model: '', photos: false, notificationPreview: false, autoPortrait: true, imageUsage: { images: 0, usd: null }, doNotDisturb: false,
    theme: 'dark', version: '', openChat: 0, openRoom: '', feedNotification: false,
    voiceEnabled: false, voicePython: '', voiceExtraPath: '', voiceModelDir: '', voiceSpeaker: '',
    sttEngine: 'openai', sttModelDir: '', sttComputeType: 'int8_float16' },
  engine: { phase: 'stopped', memoryReady: false },
  rooms: {},
  activeRoom: '',
  models: { phase: 'missing' },
  feed: { unseen: false, unlockSeen: false },
  voice: { phase: 'off' },
  overlay: { open: false, suppressed: false, appWatching: false, leaving: '', greet: 0, inputRequest: 0,
    activity: 'idle', activityEndsAt: null, mood: 'neutral', scale: 1, alwaysOnTop: true, outfit: 'auto', volume: 0.8, speed: 1,
    perch: 'none', dock: '', peek: false },
  call: IDLE_CALL,
  pack: { status: 'none', dir: '', rev: 0, photos: {} },
})

export class Store {
  private state = initialState()
  private rev = 0

  constructor(private readonly publish: (patch: Patch) => void) {}

  get current(): Readonly<MainState> {
    return this.state
  }

  snapshot(): Snapshot {
    return { rev: this.rev, state: structuredClone(this.state) }
  }

  /** 이전 값의 필드가 남으면 안 되는 상태(models, rooms)는 통째로 바꾼다. */
  replace<K extends keyof MainState>(key: K, value: MainState[K]): void {
    this.publishKey(key, value)
  }

  update<K extends Exclude<keyof MainState, 'activeRoom'>>(key: K, change: Partial<MainState[K]>): void {
    this.publishKey(key, { ...this.state[key], ...change } as MainState[K])
  }

  private publishKey<K extends keyof MainState>(key: K, next: MainState[K]): void {
    if (JSON.stringify(next) === JSON.stringify(this.state[key])) return
    this.state = { ...this.state, [key]: next }
    this.rev += 1
    this.publish({ rev: this.rev, ops: [{ op: 'replace', path: `/${key}`, value: next }] })
  }
}
