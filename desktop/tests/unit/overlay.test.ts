import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OverlayController, type OverlayWindow } from '../../src/main/overlay/controller'
import { dragOverlay, placeOverlay, type Rect } from '../../src/main/overlay/geometry'
import { loadPack } from '../../src/main/pack/loader'
import { SettingsStore } from '../../src/main/settings/app-settings'
import { Store } from '../../src/main/state/store'
import { Director, type DirectorInput } from '../../src/renderer/character/director'
import { MAX_SENTENCE, SentenceFeeder, splitSentences } from '../../src/renderer/overlay/sentences'
import { Speaker, type Bubble, type SpeakerDeps } from '../../src/renderer/overlay/speaker'

const PRIMARY: Rect = { x: 0, y: 0, width: 1920, height: 1040 }
const SECOND: Rect = { x: 1920, y: 0, width: 1280, height: 720 }

const temp: string[] = []
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), 'r3-'))
  temp.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('오버레이 자리', () => {
  it('저장한 자리가 없으면 주 모니터 오른쪽 아래(발 아래 그림자 여백만큼 작업 영역 밖으로 내려간다)', () => {
    expect(placeOverlay(null, 1, [PRIMARY])).toEqual({ x: 1920 - 420 - 24, y: 1040 - 640 + 19, width: 420, height: 640 })
  })

  it('두 번째 모니터에 저장한 자리를 지키고, 그 모니터가 빠지면 주 모니터로', () => {
    const saved = { x: 2400, y: 40 }
    expect(placeOverlay(saved, 1, [PRIMARY, SECOND])).toMatchObject(saved)
    expect(placeOverlay(saved, 1, [PRIMARY])).toMatchObject({ x: 1476, y: 419 })
  })

  it('작업 영역 밖으로 나가지 않고, 화면이 작으면 창을 줄인다', () => {
    expect(placeOverlay({ x: 1800, y: 600 }, 1, [PRIMARY])).toMatchObject({ x: 1500, y: 419 })
    expect(placeOverlay(null, 1.4, [SECOND])).toMatchObject({ height: 720 })
    expect(dragOverlay({ x: -50, y: 10 }, { x: 100, y: 100 }, 1, PRIMARY)).toMatchObject({ x: 0, y: 0 })
  })
})

describe('문장 나누기', () => {
  it('끝난 문장만 먼저 내고 확정되면 나머지를 낸다', () => {
    const feeder = new SentenceFeeder()
    expect(feeder.take('a', '왔어? 비 오', false)).toEqual(['왔어?'])
    expect(feeder.take('a', '왔어? 비 오는데', false)).toEqual([])
    expect(feeder.take('a', '왔어? 비 오는데', true)).toEqual(['비 오는데'])
    expect(feeder.take('a', '왔어? 비 오는데', true)).toEqual([])
  })

  it('긴 문장은 서버 상한 안에서 나눈다', () => {
    const { done, rest } = splitSentences(`${'가'.repeat(100)}, ${'나'.repeat(100)}. 끝`)
    expect(done.every((sentence) => sentence.length <= MAX_SENTENCE)).toBe(true)
    expect(done).toHaveLength(2)
    expect(rest.trim()).toBe('끝')
  })
})

function speaker(options: { voice?: boolean; sounded?: boolean } = {}) {
  const shown: (string | null)[] = []
  const spoken: string[] = []
  const deps: SpeakerDeps = {
    voiceReady: () => options.voice ?? false,
    sound: async (text, onStart) => {
      spoken.push(text)
      if (options.sounded ?? true) onStart()
      return options.sounded ?? true
    },
    stopSound: () => {},
    show: (bubble: Bubble | null) => shown.push(bubble?.text ?? null),
    wait: () => Promise.resolve(),
  }
  return { speaker: new Speaker(deps), shown, spoken }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 10))

describe('말풍선과 목소리', () => {
  it('목소리가 있으면 소리를 내고 같은 말은 한 말풍선에 잇는다', async () => {
    const { speaker: s, shown, spoken } = speaker({ voice: true })
    s.say('a', '왔어?')
    s.say('a', '비 오는데.')
    await settle()
    expect(spoken).toEqual(['왔어?', '비 오는데.'])
    expect(shown).toContain('왔어? 비 오는데.')
    expect(shown.at(-1)).toBeNull() // 다 읽으면 사라진다
  })

  it('목소리가 실패해도 글자는 나온다', async () => {
    const { speaker: s, shown } = speaker({ voice: true, sounded: false })
    s.say('a', '안녕')
    await settle()
    expect(shown).toContain('안녕')
  })

  it('입력 중에는 미루고, 기본 앱을 보고 있으면 말풍선 없이 말만 한다', async () => {
    const { speaker: s, shown, spoken } = speaker({ voice: true })
    s.setHeld(true)
    s.say('a', '나중에')
    await settle()
    expect(spoken).toEqual([])
    s.setBubbleHidden(true)
    s.setHeld(false)
    await settle()
    expect(spoken).toEqual(['나중에'])
    expect(shown.filter(Boolean)).toEqual([])
  })
})

describe('연출', () => {
  const input: DirectorInput = { activity: 'shop', mood: 'neutral', together: 'idle', listening: false,
    thinking: false, speaking: false, mouth: 0, pointer: null, hour: 14 }
  const seeded = () => {
    let seed = 7
    return () => (seed = (seed * 16807) % 2147483647) / 2147483647
  }

  it('30분 동안 깜빡임 간격이 고르지 않다(변동계수 0.3 이상)', () => {
    const director = new Director({ rng: seeded() })
    const starts: number[] = []
    let closed = false
    for (let frame = 0; frame < 30 * 60 * 30; frame += 1) {
      const out = director.update(1 / 30, input)
      const now = out.eye_l! < 0.5
      if (now && !closed) starts.push(frame / 30)
      closed = now
    }
    const gaps = starts.slice(1).map((at, i) => at - starts[i]!)
    const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length
    const spread = Math.sqrt(gaps.reduce((a, b) => a + (b - mean) ** 2, 0) / gaps.length)
    expect(spread / mean).toBeGreaterThanOrEqual(0.3)
  })

  it('말할 때 입이 움직이고 끝나면 닫힌다', () => {
    const director = new Director({ rng: seeded() })
    expect(director.update(0.03, { ...input, speaking: true, mouth: 0.8 }).mouth_open).toBeCloseTo(0.8)
    let out = director.update(0.03, input)
    for (let i = 0; i < 60; i += 1) out = director.update(0.03, input)
    expect(out.mouth_open).toBeCloseTo(0, 2)
  })

  it('같은 반응이 이어지지 않고, 큰 동작은 30분에 두 번까지', () => {
    const director = new Director({ rng: seeded() })
    const names = [director.react('head'), director.react('head'), director.react('head')]
    expect(names[0]).not.toBe(names[1])
    expect(names[1]).not.toBe(names[2])
    expect([director.react('stretch'), director.react('stretch'), director.react('stretch')].at(-1)).toBeNull()
  })
})

describe('캐릭터 팩', () => {
  const write = (dir: string, path: string, value: unknown) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), typeof value === 'string' ? value : JSON.stringify(value))
  }
  const info = { format: 1, id: 't', name: '시험', version: '1.0.0', character_id: 'default' }

  it('모델과 목소리를 찾는다', () => {
    const dir = folder()
    write(dir, 'pack.json', info)
    write(dir, 'avatar/model/sub/a.model3.json', '{}')
    write(dir, 'voice/voice.json', { engine: 'qwen3-tts-fast', speaker: 'seoha', model_dir: 'model' })
    mkdirSync(join(dir, 'voice', 'model'))
    const result = loadPack(dir)
    expect(result.ok && result.pack.modelUrl).toBe('pack://pack/avatar/model/sub/a.model3.json')
    expect(result.ok && result.pack.voice?.modelDir).toBe(join(dir, 'voice', 'model'))
  })

  it.each([
    ['missing_pack_json', () => {}],
    ['character_mismatch', (dir: string) => write(dir, 'pack.json', { ...info, character_id: 'other' })],
    ['schema:pack.json:format', (dir: string) => write(dir, 'pack.json', { ...info, format: 2 })],
    ['path_escape', (dir: string) => {
      write(dir, 'pack.json', info)
      write(dir, 'voice/voice.json', { engine: 'x', model_dir: '../../..' })
    }],
  ])('%s', (detail, make) => {
    const dir = folder()
    make(dir)
    expect(loadPack(dir)).toEqual({ ok: false, detail })
  })
})

describe('같이 있기 창', () => {
  function setup() {
    const requests: Record<string, unknown>[] = []
    const windows: (OverlayWindow & { shown: boolean })[] = []
    const store = new Store(() => {})
    const settings = new SettingsStore(join(folder(), 'settings.json'))
    const controller = new OverlayController({
      create: (bounds) => {
        let current = bounds
        const window = { shown: true, setBounds: (next: Rect) => { current = next }, getBounds: () => current,
          show: () => { window.shown = true }, hide: () => { window.shown = false }, close: () => { window.shown = false },
          setAlwaysOnTop: () => {}, setTyping: () => {}, reload: () => {} }
        windows.push(window)
        return window
      },
      areas: () => [PRIMARY], areaAt: () => PRIMARY, cursor: () => ({ x: 100, y: 100 }),
      store, settings, opened: () => {},
      hub: { control: async (request: Record<string, unknown>) => {
        requests.push(request)
        return { ok: true as const, data: { session_id: `s-${requests.length}` } }
      } },
    })
    return { controller, store, settings, requests, windows }
  }

  it('부르면 초대를 열고 돌려보내면 인사한 뒤 닫는다', async () => {
    vi.useFakeTimers()
    const { controller, store, requests, windows } = setup()
    controller.open()
    await vi.advanceTimersByTimeAsync(0)
    expect(store.current.overlay).toMatchObject({ open: true, greet: 1 })
    controller.toggle()
    expect(store.current.overlay.leaving).toBe('bye')
    await vi.advanceTimersByTimeAsync(2300) // 손 흔들고 내려가는 연출이 끝난 뒤
    expect(store.current.overlay.open).toBe(false)
    expect(windows[0]!.shown).toBe(false)
    expect(requests.map((request) => request.type)).toEqual(['session.start', 'session.end'])
    controller.open()
    expect(store.current.overlay.greet).toBe(0) // "왔어"는 첫 호출에만
    vi.useRealTimers()
  })

  it('전체 화면이면 내려갔다가 돌아온다', () => {
    const { controller, store, windows } = setup()
    controller.open()
    controller.setSuppressed(true)
    expect([windows[0]!.shown, controller.visible]).toEqual([false, false])
    controller.setSuppressed(false)
    expect([windows[0]!.shown, controller.visible, store.current.overlay.open]).toEqual([true, true, true])
  })

  it('방문이 시작돼 초대가 끝나면 가게에 갔다고 하고 내려간다', async () => {
    const { controller, store } = setup()
    controller.open()
    await new Promise((resolve) => setTimeout(resolve, 0))
    controller.onEvents([{ seq: 1, type: 'invite.ended', at: '', session_id: 's-1' },
      { seq: 2, type: 'visit.started', at: '', session_id: 's-2' }])
    expect(store.current.overlay.leaving).toBe('visit')
    controller.hide()
  })
})

describe('조용히 하기', () => {
  it('누른 답만 조용해지고, 그 사이에 온 다음 답은 소리를 낸다', async () => {
    const sounded: string[] = []
    let release: (ok: boolean) => void = () => {}
    const speaker = new Speaker({ voiceReady: () => true, show: () => {}, wait: () => Promise.resolve(),
      stopSound: () => release(false),
      sound: (text, onStart) => { sounded.push(text); onStart(); return new Promise((resolve) => { release = resolve }) } })
    speaker.say('turn-1:0', '하나.')
    speaker.say('turn-1:1', '둘.')
    speaker.hush()
    speaker.say('turn-2:0', '셋.')
    await vi.waitFor(() => expect(sounded).toEqual(['하나.', '셋.']))
  })
})
