/**
 * 통화의 상태(screens.md 3절). 엔진의 call.* 이벤트와 화면의 요청을 잇고 창을 여닫는다.
 * electron에 기대지 않아 시험에서 그대로 쓴다. 30초 시한은 엔진만 잰다.
 */
import type { EngineEvent } from '../../shared/engine-types'
import { IDLE_CALL, type CallBlock, type CallPrefs, type CallState } from '../../shared/call'
import type { AppError, Result, VoiceState } from '../../shared/ipc'

/** 다시 연결할 때 받은 지난 벨은 울리지 않는다. */
const STALE_RING_MS = 35_000

export interface CallDeps {
  /** 영상 통화 기능이 켜져 있다. 꺼져 있으면 음성으로 건다. */
  videoAllowed: boolean
  control(roomId: string, request: Record<string, unknown>, expected: string): Promise<Result<Record<string, unknown>>>
  publish(state: CallState): void
  voice(): VoiceState
  /** OpenAI 듣기를 골랐는데 저장한 키가 없다. */
  sttKeyMissing?(): boolean
  /** 내려가 있으면 음성 서버를 올린다. */
  ensureVoice(): void
  /** 말을 멈추고 듣기 상태를 버린다. */
  stopVoice(sessionId: string): void
  prefs(): CallPrefs
  windows: { openCall(): void; closeCall(): void; openRinging(): void; closeRinging(): void }
  /** 통화가 시작·끝났다. 오버레이를 내리거나 올린다. */
  changed(): void
  now?(): number
}

export function callBlock(voice: VoiceState, sttKeyMissing = false): CallBlock {
  if (voice.phase === 'ready') {
    if (!voice.tier) return 'loading' // health를 아직 못 받았다.
    if (voice.tier !== 'full') return 'vram'
    if (voice.listen) return ''
    return sttKeyMissing ? 'key_missing' : 'stt_missing'
  }
  if (voice.phase === 'loading' || voice.detail === 'idle') return 'loading'
  if (voice.phase === 'failed') return voice.detail === 'vram_low' ? 'vram' : 'failed'
  return 'voice_off'
}

export class CallController {
  private call: CallState = IDLE_CALL

  constructor(private readonly deps: CallDeps) {}

  get state(): CallState {
    return this.call
  }

  /** 목소리 상태나 통화 설정이 바뀌었다. */
  refresh(): void {
    this.publish({})
  }

  async dial(roomId: string, wanted: boolean): Promise<Result<null>> {
    const video = wanted && this.deps.videoAllowed
    // 통화는 앱 전체에서 하나다. 벨이 울리는 동안에도 다른 친구에게 걸지 않는다.
    if (this.call.phase !== 'idle' && this.call.roomId !== roomId) return { ok: false, error: refused('busy') }
    if (this.call.phase === 'active') {
      this.deps.windows.openCall()
      return ok()
    }
    const blocked = callBlock(this.deps.voice(), this.deps.sttKeyMissing?.())
    if (blocked) {
      this.deps.ensureVoice()
      return { ok: false, error: refused(blocked) }
    }
    const result = await this.deps.control(roomId, { type: 'session.start', kind: 'call', video }, 'session.started')
    if (!result.ok) return result.error.detail === 'call_busy' ? { ok: false, error: refused('busy') } : result
    this.deps.windows.closeRinging()
    this.open({ roomId, sessionId: String(result.data.session_id), video, direction: 'out' })
    return ok()
  }

  async answer(accept: boolean): Promise<Result<null>> {
    if (this.call.phase !== 'ringing') return ok()
    const { roomId, sessionId, video } = this.call
    this.deps.windows.closeRinging()
    const result = await this.deps.control(roomId, { type: 'call.answer', session_id: sessionId, accept }, 'call.ack')
    if (this.call.phase !== 'ringing' || this.call.sessionId !== sessionId) return ok()
    if (!accept || !result.ok) {
      this.reset()
      return result.ok ? ok() : result
    }
    this.deps.ensureVoice()
    this.open({ roomId, sessionId, video, direction: 'in' })
    return ok()
  }

  async hangup(): Promise<void> {
    const { phase, roomId, sessionId } = this.call
    if (phase === 'ringing') {
      await this.answer(false)
      return
    }
    if (phase !== 'active') return
    this.finish(sessionId)
    await this.deps.control(roomId, { type: 'session.end', session_id: sessionId }, 'session.ack')
  }

  onEvents(roomId: string, events: EngineEvent[]): void {
    const now = this.deps.now?.() ?? Date.now()
    for (const event of events) {
      const session = event.session_id ?? ''
      if (event.type === 'call.ringing') {
        if (this.call.phase !== 'idle' || now - Date.parse(event.at) > STALE_RING_MS) continue
        this.publish({ phase: 'ringing', roomId, sessionId: session, video: !!event.video, direction: 'in', startedAt: event.at })
        this.deps.windows.openRinging()
      } else if (roomId !== this.call.roomId || session !== this.call.sessionId) {
        continue
      } else if (event.type === 'call.missed' || event.type === 'call.declined') {
        if (this.call.phase === 'ringing') this.reset()
      } else if (event.type === 'call.ended' && this.call.phase === 'active') {
        this.finish(session)
      }
    }
  }

  private open(call: Pick<CallState, 'roomId' | 'sessionId' | 'video' | 'direction'>): void {
    this.publish({ ...call, phase: 'active', startedAt: new Date(this.deps.now?.() ?? Date.now()).toISOString() })
    this.deps.windows.openCall()
    this.deps.changed()
  }

  private finish(sessionId: string): void {
    this.publish({ phase: 'idle', roomId: '', sessionId: '' })
    this.deps.stopVoice(sessionId)
    this.deps.windows.closeCall()
    this.deps.changed()
  }

  private reset(): void {
    this.publish({ phase: 'idle', roomId: '', sessionId: '' })
    this.deps.windows.closeRinging()
  }

  private publish(change: Partial<CallState>): void {
    this.call = { ...this.call, ...change, blocked: callBlock(this.deps.voice(), this.deps.sttKeyMissing?.()), prefs: this.deps.prefs() }
    this.deps.publish(this.call)
  }
}

function ok(): Result<null> {
  return { ok: true, data: null }
}

function refused(blocked: Exclude<CallBlock, ''>): AppError {
  return { code: 'engine_rejected', detail: blocked, retryable: false, userMessage: '지금은 통화할 수 없어요.', action: 'none' }
}
