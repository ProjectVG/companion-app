/** 실제 음성 서버(가짜 TTS)를 띄워 앱의 Supervisor·클라이언트와 맞춘다. 모델·GPU를 쓰지 않는다. */
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { voiceLaunch } from '../../src/main/supervisor/voice'
import { ProcessSupervisor, type Status } from '../../src/main/supervisor/process'
import { VoiceService } from '../../src/main/voice/service'
import type { VoiceState } from '../../src/shared/ipc'

const spec = (extra: string[] = []) => {
  const base = voiceLaunch({ python: process.env.COMPANION_PYTHON ?? 'python',
    source: join(__dirname, '..', '..', '..', 'voice', 'src'), extraPath: '', engine: 'fake', modelDir: null })
  return { ...base, args: [...base.args, ...extra] }
}

function service(extra: string[] = []) {
  const states: VoiceState[] = []
  const voice = new VoiceService({ launch: () => ({ spec: spec(extra) }), publish: (state) => states.push(state),
    keepAlive: () => false })
  const until = async (phase: VoiceState['phase']) => {
    for (let i = 0; i < 300 && voice.current.phase !== phase; i += 1) await new Promise((r) => setTimeout(r, 50))
    expect(voice.current.phase).toBe(phase)
  }
  return { voice, states, until }
}

describe('음성 서버', () => {
  it('준비되면 말한 조각을 받는다', async () => {
    const { voice, until } = service()
    await voice.ensure()
    await until('ready')
    let bytes = 0
    const end = await voice.say('s1', '안녕', (pcm) => { bytes += pcm.length })
    expect(end).toEqual({ truncated: false })
    expect(bytes).toBe(24000 * 0.24 * 2)
    await voice.close()
  })

  it('그래픽 메모리가 부족하면 다시 띄우지 않고 이유를 남긴다', async () => {
    const { voice, until } = service(['--vram-free-mb', '1000'])
    await voice.ensure()
    await until('failed')
    expect(voice.current.detail).toBe('vram_low')
    expect((await voice.say('s1', '안녕', () => {})).error).toBe('voice_unavailable')
    await voice.close()
  })

  it('진행 줄이 끊기면 실패로 본다', async () => {
    const script = `console.log('{"event":"listening","port":1}'); console.log('{"event":"loading","stage":"tts"}'); setInterval(() => {}, 1000)`
    const supervisor = new ProcessSupervisor({ launch: () => ({ command: process.execPath, args: ['-e', script] }),
      startTimeoutMs: 30_000, progressTimeoutMs: 500, stopTimeoutMs: 200, restartDelaysMs: [] })
    const failed = new Promise<Status>((resolve) => supervisor.on('status', (status) => {
      if (status.phase === 'failed') resolve(status)
    }))
    supervisor.start()
    expect((await failed).detail).toBe('start_timeout')
  })
})
