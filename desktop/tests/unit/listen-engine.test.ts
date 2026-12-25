/** 통화의 듣기를 OpenAI에 맡기는 설정: 키 전달, 막힘 이유, 늦게 오는 결과. */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { callBlock } from '../../src/main/call/controller'
import { SettingsStore } from '../../src/main/settings/app-settings'
import { voiceLaunch } from '../../src/main/supervisor/voice'
import { Uplink } from '../../src/renderer/call/uplink'
import type { Heard, ListenFlags } from '../../src/shared/call'

const KEY = 'sk-test-SECRET123'
const base = { python: 'python', source: 'src', extraPath: '', engine: 'qwen3' as const, modelDir: 'm',
  sttModelDir: 'whisper', sttComputeType: 'int8_float16' }

describe('듣기 방식', () => {
  it('기본은 OpenAI', () => {
    const store = new SettingsStore(join(mkdtempSync(join(tmpdir(), 'listen-')), 'app-settings.json'))
    expect(store.current.sttEngine).toBe('openai')
  })

  it('OpenAI면 키는 환경 변수로만 넘기고 듣기 모델은 올리지 않는다', () => {
    const spec = voiceLaunch({ ...base, sttEngine: 'openai', openaiKey: KEY })
    expect(spec.args.join(' ')).toContain('--stt openai')
    expect(spec.args).not.toContain('--stt-model-dir')
    expect(spec.args.join(' ')).not.toContain(KEY)
    expect(spec.env?.OPENAI_API_KEY).toBe(KEY)
  })

  it('내 PC면 지금처럼 모델 폴더를 넘기고 키를 주지 않는다', () => {
    const spec = voiceLaunch({ ...base, sttEngine: 'local', openaiKey: KEY })
    expect(spec.args).toContain('--stt-model-dir')
    expect(spec.env).not.toHaveProperty('OPENAI_API_KEY')
  })

  it('키가 없으면 통화가 막힌 이유로 알려 준다', () => {
    const voice = { phase: 'ready' as const, tier: 'full' as const, listen: false }
    expect(callBlock(voice, true)).toBe('key_missing')
    expect(callBlock(voice, false)).toBe('stt_missing')
    expect(callBlock({ ...voice, listen: true }, false)).toBe('')
  })
})

describe('늦게 오는 받아 적기', () => {
  afterEach(() => { vi.useRealTimers() })

  it('결과를 기다리는 동안에도 조각을 보내고, 조각이 없으면 빈 요청으로 가져온다', async () => {
    vi.useFakeTimers()
    const answers: Heard[][] = [[{ type: 'pending' }], [{ type: 'pending' }], [{ type: 'pending' }],
      [{ type: 'final', text: '안녕', ms: 900 }]]
    const sent: number[] = []
    const heard: string[] = []
    const uplink = new Uplink(async (pcm: Uint8Array, _flags: ListenFlags) => {
      sent.push(pcm.length)
      return answers.shift() ?? []
    }, () => ({ speaking: false, headphones: true, ptt: false }), (event) => heard.push(event.type))
    uplink.push(new Uint8Array(2048))
    await vi.advanceTimersByTimeAsync(10)
    uplink.push(new Uint8Array(2048))
    await vi.advanceTimersByTimeAsync(1000)
    expect(sent).toEqual([2048, 2048, 0, 0])
    expect(heard).toEqual(['pending', 'pending', 'pending', 'final'])
  })

  it('보내기가 실패하면 더 묻지 않는다', async () => {
    vi.useFakeTimers()
    let calls = 0
    const uplink = new Uplink(async () => {
      calls += 1
      if (calls === 1) return [{ type: 'pending' }]
      throw new Error('listen_failed')
    }, () => ({ speaking: false, headphones: true, ptt: false }), () => {})
    uplink.push(new Uint8Array(2))
    await vi.advanceTimersByTimeAsync(2000)
    expect(calls).toBe(2)
  })
})
