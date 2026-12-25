/**
 * 음성 서버의 수명과 말하기(voice-server.md 4절). 목소리는 선택 기능이라 어떤 실패도 대화를 막지 않는다.
 * 앱이 시작될 때 뒤에서 미리 올리고, 30분 동안 말이 없고 오버레이가 꺼져 있으면 내려 VRAM을 돌려준다.
 */
import { VoiceClient, type TtsEnd } from '../clients/voice'
import { ProcessSupervisor, type LaunchSpec, type Status, type SupervisorOptions } from '../supervisor/process'
import type { Heard, ListenFlags } from '../../shared/call'
import type { VoiceState } from '../../shared/ipc'

export const VOICE_PROGRESS_TIMEOUT_MS = 240_000
export const VOICE_TOTAL_TIMEOUT_MS = 600_000
const IDLE_STOP_MS = 30 * 60_000

type Launch = { spec: LaunchSpec } | { missing: 'disabled' | 'not_configured' }

export interface VoiceDeps {
  /** null이면 켜지 않는다(꺼 둠 또는 설정 부족). */
  launch(): Launch | Promise<Launch>
  publish(state: VoiceState): void
  /** 오버레이가 떠 있으면 내리지 않는다. */
  keepAlive(): boolean
  log?(event: string, detail: Record<string, string | undefined>): void
  supervisor?: Partial<SupervisorOptions>
  idleStopMs?: number
}

export class VoiceService {
  private supervisor: ProcessSupervisor | null = null
  private client: VoiceClient | null = null
  private state: VoiceState = { phase: 'off' }
  private key = ''
  private speaking = new Map<string, AbortController>()
  private idle: NodeJS.Timeout | undefined
  private work: Promise<void> = Promise.resolve()

  constructor(private readonly deps: VoiceDeps) {}

  get current(): VoiceState {
    return this.state
  }

  /** 설정이 바뀌었을 때도 부른다. 띄우는 명령이 같으면 아무것도 하지 않는다. */
  ensure(): Promise<void> {
    this.work = this.work.then(() => this.apply()).catch((error: unknown) => {
      this.deps.log?.('voice.failed', { detail: error instanceof Error ? error.name : 'unknown' })
    })
    return this.work
  }

  private async apply(): Promise<void> {
    const launch = await this.deps.launch()
    if ('missing' in launch) {
      await this.down()
      this.set(launch.missing === 'disabled' ? { phase: 'off' } : { phase: 'unconfigured' })
      return
    }
    const key = JSON.stringify(launch.spec)
    if (this.supervisor && key === this.key && this.state.phase !== 'failed') return this.touch()
    await this.down()
    this.key = key
    const supervisor = new ProcessSupervisor({
      startTimeoutMs: VOICE_TOTAL_TIMEOUT_MS,
      progressTimeoutMs: VOICE_PROGRESS_TIMEOUT_MS,
      ...this.deps.supervisor,
      launch: () => launch.spec,
    })
    supervisor.on('status', (status) => this.follow(supervisor, status))
    this.supervisor = supervisor
    supervisor.start()
    this.touch()
  }

  /** 한 문장을 만든다. 조각은 onPcm으로, 끝(또는 실패)은 반환값으로. */
  async say(streamId: string, text: string, onPcm: (pcm: Uint8Array) => void): Promise<TtsEnd> {
    if (!this.client || this.state.phase !== 'ready') {
      void this.ensure() // 내려가 있었으면 다시 띄운다. 이번 말은 글로만.
      return { truncated: true, error: 'voice_unavailable' }
    }
    this.touch()
    const abort = new AbortController()
    this.speaking.set(streamId, abort)
    try {
      return await this.client.tts(streamId, text, onPcm, abort.signal)
    } catch {
      return { truncated: true, error: abort.signal.aborted ? 'cancelled' : 'voice_unavailable' }
    } finally {
      this.speaking.delete(streamId)
    }
  }

  async cancel(): Promise<void> {
    for (const abort of this.speaking.values()) abort.abort()
    this.speaking.clear()
    await this.client?.cancel()
  }

  /** 통화의 듣기. 준비되지 않았으면 던진다. */
  async listen(session: string, pcm: Uint8Array, flags: ListenFlags): Promise<Heard[]> {
    if (!this.client) throw new Error('voice_unavailable')
    this.touch()
    return this.client.listen(session, pcm, flags)
  }

  async closeListen(session: string): Promise<void> {
    await this.client?.closeListen(session)
  }

  async close(): Promise<void> {
    await this.work
    await this.down()
  }

  private async down(): Promise<void> {
    clearTimeout(this.idle)
    const supervisor = this.supervisor
    this.supervisor = null
    this.client = null
    for (const abort of this.speaking.values()) abort.abort()
    await supervisor?.stop()
  }

  private follow(supervisor: ProcessSupervisor, status: Status): void {
    if (this.supervisor !== supervisor) return
    this.client = status.phase === 'ready' && status.endpoint ? new VoiceClient(status.endpoint) : null
    this.deps.log?.('voice.phase', { phase: status.phase, detail: status.detail })
    if (status.phase === 'ready') {
      this.set({ phase: 'ready' })
      this.client?.health().then((health) => {
        if (this.state.phase === 'ready') this.set({ phase: 'ready', tier: health.tier, listen: !!health.stt })
      }, () => {})
    } else if (status.phase === 'failed') {
      this.set({ phase: 'failed', detail: status.detail })
    } else if (status.phase !== 'stopping' && status.phase !== 'stopped') {
      this.set({ phase: 'loading' })
    }
  }

  private touch(): void {
    clearTimeout(this.idle)
    this.idle = setTimeout(() => {
      if (this.deps.keepAlive()) return this.touch()
      this.work = this.work.then(async () => {
        await this.down()
        this.set({ phase: 'off', detail: 'idle' })
      })
    }, this.deps.idleStopMs ?? IDLE_STOP_MS)
    this.idle.unref?.()
  }

  private set(next: VoiceState): void {
    this.state = next
    this.deps.publish(next)
  }
}
