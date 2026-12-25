/** 통화: 상태와 창, 끼어들 때 남기는 말, 마이크 줄, 메신저의 통화 기록. */
import { describe, expect, it } from 'vitest'
import { CallController, callBlock, type CallDeps } from '../../src/main/call/controller'
import { allowed } from '../../src/main/ipc/contract'
import { Talk, type TalkDeps } from '../../src/renderer/call/talk'
import { Uplink } from '../../src/renderer/call/uplink'
import { buildRows, toCalls, toMessages } from '../../src/renderer/app/chat/timeline'
import { CHANNEL, type VoiceState } from '../../src/shared/ipc'
import { IDLE_CALL, type CallState, type ListenFlags, type Spoken } from '../../src/shared/call'
import type { EngineEvent } from '../../src/shared/engine-types'

const ROOM = 'c:liria'
const NOW = Date.parse('2026-12-15T20:00:00Z')
const READY: VoiceState = { phase: 'ready', tier: 'full', listen: true }
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
const event = (type: string, fields: Partial<EngineEvent> = {}): EngineEvent =>
  ({ seq: 1, type, at: new Date(NOW).toISOString(), ...fields })

function controller(voice: VoiceState = READY, videoAllowed = true) {
  const log: string[] = []
  const videos: unknown[] = []
  const rooms: string[] = []
  let state: CallState = IDLE_CALL
  const deps: CallDeps = {
    videoAllowed,
    control: async (roomId, request) => {
      rooms.push(roomId)
      log.push(`${request.type}${'accept' in request ? `:${request.accept}` : ''}`)
      if ('video' in request) videos.push(request.video)
      return { ok: true, data: { session_id: 's-7' } }
    },
    publish: (next) => { state = next },
    voice: () => voice,
    ensureVoice: () => log.push('ensure'),
    stopVoice: () => log.push('stop'),
    prefs: () => IDLE_CALL.prefs,
    windows: { openCall: () => log.push('open'), closeCall: () => log.push('close'),
      openRinging: () => log.push('ring'), closeRinging: () => log.push('unring') },
    changed: () => {},
    now: () => NOW,
  }
  return { calls: new CallController(deps), log, videos, rooms, state: () => state }
}

describe('통화 상태', () => {
  it('영상 통화를 감추면 음성으로 건다', async () => {
    const off = controller(READY, false)
    await off.calls.dial(ROOM, true)
    expect(off.videos).toEqual([false])
    expect(off.state().video).toBe(false)
    const on = controller()
    await on.calls.dial(ROOM, true)
    expect(on.videos).toEqual([true])
  })

  it('통화 중에는 다른 친구에게 걸지 않고, 걸려 온 통화의 요청은 그 친구에게 간다', async () => {
    const { calls, log, rooms, state } = controller()
    calls.onEvents('c:jiwoo', [event('call.ringing', { session_id: 's-3', video: false })])
    expect(state()).toMatchObject({ phase: 'ringing', roomId: 'c:jiwoo' })
    const busy = await calls.dial(ROOM, false)
    expect(busy.ok ? '' : busy.error.detail).toBe('busy')
    await calls.answer(true)
    expect(rooms).toEqual(['c:jiwoo'])
    const again = await calls.dial(ROOM, false)
    expect(again.ok ? '' : again.error.detail).toBe('busy')
    // 다른 방의 통화 이벤트는 이 통화를 끝내지 않는다.
    calls.onEvents(ROOM, [event('call.ended', { session_id: 's-3' })])
    expect(state().phase).toBe('active')
    await calls.hangup()
    expect(rooms).toEqual(['c:jiwoo', 'c:jiwoo'])
    expect(log).toContain('session.end')
  })

  it('못 거는 이유를 가린다', () => {
    expect(callBlock(READY)).toBe('')
    expect(callBlock({ phase: 'ready', tier: 'voice', listen: false })).toBe('vram')
    expect(callBlock({ phase: 'ready', tier: 'full', listen: false })).toBe('stt_missing')
    expect(callBlock({ phase: 'failed', detail: 'vram_low' })).toBe('vram')
    expect(callBlock({ phase: 'off', detail: 'idle' })).toBe('loading')
    expect(callBlock({ phase: 'off' })).toBe('voice_off')
  })

  it('목소리가 없으면 세션을 만들지 않는다', async () => {
    const { calls, log } = controller({ phase: 'off' })
    const result = await calls.dial(ROOM, false)
    expect(result.ok ? '' : result.error.detail).toBe('voice_off')
    expect(log).toEqual(['ensure'])
  })

  it('걸고 끊는다', async () => {
    const { calls, log, state } = controller()
    await calls.dial(ROOM, true)
    expect(state()).toMatchObject({ phase: 'active', sessionId: 's-7', video: true, direction: 'out' })
    await calls.hangup()
    expect(state().phase).toBe('idle')
    expect(log).toEqual(['session.start', 'unring', 'open', 'stop', 'close', 'session.end'])
  })

  it('걸려 온 전화를 받거나, 놓치면 창을 닫는다', async () => {
    const answered = controller()
    answered.calls.onEvents(ROOM, [event('call.ringing', { session_id: 's-3', video: false })])
    expect(answered.state().phase).toBe('ringing')
    await answered.calls.answer(true)
    expect(answered.log).toEqual(['ring', 'unring', 'call.answer:true', 'ensure', 'open'])

    const missed = controller()
    missed.calls.onEvents(ROOM, [event('call.ringing', { session_id: 's-3' })])
    missed.calls.onEvents(ROOM, [event('call.missed', { session_id: 's-3' })])
    expect([missed.state().phase, missed.log]).toEqual(['idle', ['ring', 'unring']])
  })

  it('다시 연결하며 받은 지난 벨은 울리지 않고, 엔진이 끝낸 통화는 창을 닫는다', async () => {
    const { calls, log, state } = controller()
    calls.onEvents(ROOM, [event('call.ringing', { session_id: 's-1', at: new Date(NOW - 60_000).toISOString() })])
    expect(log).toEqual([])
    await calls.dial(ROOM, false)
    calls.onEvents(ROOM, [event('call.ended', { session_id: 's-7' })])
    expect([state().phase, log.at(-1)]).toEqual(['idle', 'close'])
  })

  it('통화 요청은 정해진 창에서만 받는다', () => {
    expect(allowed(CHANNEL.callListen, 'call')).toBe(true)
    expect(allowed(CHANNEL.callListen, 'overlay')).toBe(false)
    expect(allowed(CHANNEL.callAnswer, 'app')).toBe(false)
    expect(allowed(CHANNEL.callDial, 'ringing')).toBe(false)
  })
})

function talker(heardRatio = 0.5) {
  const log: (string | Spoken)[] = []
  let finish: () => void = () => {}
  const deps: TalkDeps = {
    speak: (text, onStart) => {
      log.push(`say ${text}`)
      onStart()
      return new Promise((resolve) => { finish = resolve })
    },
    stop: () => {
      log.push('stop')
      finish()
      return heardRatio
    },
    send: async (text) => { log.push(`send ${text}`) },
    cancel: async (spoken) => { log.push(spoken) },
    subtitle: () => {},
  }
  return { talk: new Talk(deps), log, done: async () => { finish(); await tick() } }
}

describe('끼어들기', () => {
  it('들린 글자까지만 남기고, 취소한 뒤에 끼어든 말을 보낸다', async () => {
    const { talk, log, done } = talker(0.5)
    talk.feed('t-1', 1, ['첫 문장이야. 둘째 문장은 조금 길어.'], true)
    await done()
    expect(talk.interrupt()).toBe(true)
    await talk.heard('잠깐만')
    const spoken = log.find((entry) => typeof entry !== 'string') as Spoken
    // "첫 문장이야." 7글자 + 공백 뒤 둘째 문장(13글자)의 절반
    expect(spoken).toEqual({ turnId: 't-1', attempt: 1, messageIndex: 0, chars: 8 + 7 })
    expect(log.slice(-2)).toEqual([spoken, 'send 잠깐만'])
    talk.feed('t-1', 1, ['첫 문장이야. 둘째 문장은 조금 길어. 셋째.'], true) // 취소한 답의 늦은 조각
    expect(log.filter((entry) => entry === 'say 셋째.')).toEqual([])
  })

  it('답을 만드는 중이고 아직 말이 없으면 0글자로 취소한다', () => {
    const { talk, log } = talker()
    talk.started('t-2', 1)
    expect(talk.interrupt()).toBe(true)
    expect(log).toEqual([{ turnId: 't-2', attempt: 1, messageIndex: 0, chars: 0 }])
  })

  it('다 말한 뒤에는 취소하지 않고, 기록에 없는 말은 멈추기만 한다', async () => {
    const { talk, log, done } = talker()
    talk.feed('t-3', 1, ['응.'], true)
    await done()
    expect(talk.interrupt()).toBe(false)
    talk.say('듣고 있어?')
    expect(talk.interrupt()).toBe(true)
    expect(log).toEqual(['say 응.', 'say 듣고 있어?', 'stop'])
  })
})

describe('마이크 줄', () => {
  it('앞 요청을 기다리는 동안 쌓인 조각을 한 번에 보내고, 손을 떼면 끝을 알린다', async () => {
    const sent: [number, boolean][] = []
    let release: () => void = () => {}
    const uplink = new Uplink(
      (pcm: Uint8Array, flags: ListenFlags) => {
        sent.push([pcm.length, flags.end])
        return new Promise((resolve) => { release = () => resolve([]) })
      },
      () => ({ speaking: false, headphones: true, ptt: true }),
      () => {},
    )
    uplink.push(new Uint8Array(2048))
    uplink.push(new Uint8Array(2048))
    uplink.push(new Uint8Array(2048))
    uplink.end()
    release()
    await tick()
    release()
    await tick()
    expect(sent).toEqual([[2048, false], [4096, true]])
  })
})

describe('메신저의 통화 기록', () => {
  const at = (seconds: number) => new Date(NOW + seconds * 1000).toISOString()
  const events: EngineEvent[] = [
    { seq: 1, type: 'call.started', at: at(0), session_id: 's-1', video: false },
    { seq: 2, type: 'input.accepted', at: at(5), text: '여보세요', message_id: 'm1', channel: 'call' },
    { seq: 3, type: 'call.ended', at: at(65), session_id: 's-1', duration_s: 65 },
    { seq: 4, type: 'call.missed', at: at(100), session_id: 's-2' },
  ]

  it('통화 중의 말은 통화 줄 아래에 접고, 펼치면 보인다', () => {
    const calls = toCalls(events)
    expect(calls.map((call) => [call.status, call.durationS])).toEqual([['ended', 65], ['missed', 0]])
    const folded = buildRows(toMessages(events), [], false, new Set(), calls)
    expect(folded.map((row) => row.kind)).toEqual(['date', 'call', 'call'])
    const open = buildRows(toMessages(events), [], false, new Set(['s-1']), calls)
    expect(open.map((row) => row.kind)).toEqual(['date', 'call', 'message', 'call'])
  })
})
