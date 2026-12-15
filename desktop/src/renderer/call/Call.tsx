/** 통화 창: 음성·영상, 듣기와 끼어들기, 자막, 마이크 선택(screens.md 3절). */
import { useEffect, useRef, useState } from 'react'
import type { EngineEvent } from '../../shared/engine-types'
import type { Heard } from '../../shared/call'
import type { MainState } from '../../shared/ipc'
import { Player } from '../audio/player'
import type { AvatarRenderer } from '../character/contract'
import { Director } from '../character/director'
import { loadCubismCore } from '../overlay/core'
import { useMainState } from '../shared/useCompanion'
import { openMic, tone } from './sound'
import { Talk } from './talk'
import { Uplink } from './uplink'

/** 말이 없으면 서하가 먼저 묻는다. */
const SILENCE_MS = 8000
const MAX_NUDGES = 2

export function Call() {
  const state = useMainState()
  if (!state) return <main className="call">연결하는 중…</main>
  if (state.call.phase !== 'active') return <main className="call">통화가 끝났어요</main>
  return <Live key={state.call.sessionId} state={state} />
}

function Live({ state }: { state: MainState }) {
  const call = state.call
  const prefs = call.prefs
  const latest = useRef(state)
  latest.current = state

  const [ringing, setRinging] = useState(call.direction === 'out')
  const [subtitle, setSubtitle] = useState('')
  const [muted, setMuted] = useState(false)
  const [holding, setHolding] = useState(false)
  const [micError, setMicError] = useState('')
  const [notice, setNotice] = useState('')
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [elapsed, setElapsed] = useState(0)
  const flags = useRef({ muted: false, holding: false, halfDuplex: false, userSpeaking: false, barged: false,
    emptyBarges: 0, quietAt: performance.now(), nudges: 0, ringing: call.direction === 'out' })
  flags.current.muted = muted
  flags.current.ringing = ringing

  const player = useRef(new Player())
  const playing = useRef<{ finish: () => void; text: string; streaming: boolean } | null>(null)
  const talk = useRef<Talk | null>(null)
  talk.current ??= new Talk({
    speak: (text, onStart) => new Promise<void>((resolve) => {
      const audio = player.current
      const streamId = crypto.randomUUID()
      const { overlay, presence } = latest.current
      audio.volume = overlay.volume
      // 자다가 받은 전화는 느리게 말한다.
      audio.speed = overlay.speed * (presence.current?.awake === false ? 0.92 : 1)
      audio.begin()
      let started = false
      const finish = () => {
        offChunk()
        offEnd()
        playing.current = null
        resolve()
      }
      const offChunk = window.companion.voice!.onChunk((chunk) => {
        if (chunk.streamId !== streamId) return
        audio.push(chunk.pcm)
        if (!started) {
          started = true
          onStart()
        }
      })
      const offEnd = window.companion.voice!.onEnd((end) => {
        if (end.streamId !== streamId) return
        if (playing.current) playing.current.streaming = false
        offChunk()
        offEnd()
        // 소리가 안 났으면 읽을 시간만큼 자막을 둔다.
        if (!started) {
          onStart()
          setTimeout(finish, Math.min(4000, text.length * 90))
        } else void audio.finished().then(finish)
      })
      playing.current = { finish, text, streaming: true }
      void window.companion.voice!.say(streamId, text)
    }),
    stop: () => {
      const now = playing.current
      const { elapsed: played, duration } = player.current.position()
      const total = now?.streaming ? Math.max(duration, (now.text.length || 1) * 0.18) : duration
      void window.companion.voice!.stop()
      player.current.stop()
      now?.finish()
      return total > 0 ? Math.min(1, played / total) : 0
    },
    send: async (text) => {
      const result = await window.companion.conv!.send(text, crypto.randomUUID(), 'call')
      if (!result.ok) setNotice(result.error.userMessage)
    },
    cancel: async (spoken) => {
      await window.companion.call!.interrupt(spoken)
    },
    subtitle: setSubtitle,
    quiet: () => { flags.current.quietAt = performance.now() },
  })

  // 서하의 답(통화 채널만).
  useEffect(() => {
    const since = Date.parse(call.startedAt) - 2000
    const onEvents = (events: EngineEvent[]) => {
      for (const event of events) {
        if (event.channel !== 'call' || Date.parse(event.at) < since) continue
        if (event.type === 'turn.started') {
          setNotice('')
          talk.current!.started(event.turn_id!, event.attempt!)
        } else if (event.type === 'reply.completed' && !event.redacted) {
          talk.current!.feed(event.turn_id!, event.attempt!,
            event.messages?.map((message) => message.text) ?? [event.text ?? ''], true)
        } else if (event.type === 'turn.failed') {
          talk.current!.failed(event.turn_id!)
          if (event.code !== 'interrupted') setNotice('답을 만들지 못했어요.')
        }
      }
    }
    const offEvents = window.companion.conv!.onEvents(onEvents)
    const offDelta = window.companion.conv!.onDelta((delta) => {
      if (delta.channel === 'call') talk.current!.feed(delta.turn_id, delta.attempt, delta.messages, false)
    })
    return () => {
      offEvents()
      offDelta()
    }
  }, [call.startedAt])

  // 전화를 건 쪽이면 신호음 뒤에 받는다. 자고 있으면 더 늦게 받는다.
  useEffect(() => {
    if (call.direction === 'in') {
      talk.current!.say('여보세요, 나야.')
      return
    }
    const asleep = latest.current.presence.current?.awake === false
    const stop = tone([440, 480], 2, 0.05)
    const timer = setTimeout(() => {
      stop()
      setRinging(false)
      talk.current!.say(asleep ? '으응… 여보세요?' : '여보세요?')
    }, asleep ? 6000 + Math.random() * 2000 : 2000 + Math.random() * 2000)
    return () => {
      clearTimeout(timer)
      stop()
    }
  }, [call.direction])

  // 마이크와 듣기.
  const uplink = useRef<Uplink | null>(null)
  uplink.current ??= new Uplink(
    async (pcm, sent) => {
      const result = await window.companion.call!.listen(pcm, sent)
      if (!result.ok) throw new Error('listen_failed')
      return result.data
    },
    () => ({ speaking: talk.current!.speaking, headphones: latest.current.call.prefs.headphones,
      ptt: latest.current.call.prefs.talkMode === 'ptt' }),
    (event: Heard) => {
      const now = flags.current
      now.quietAt = performance.now()
      if (event.type === 'vad') {
        now.userSpeaking = event.state === 'start'
        if (event.state === 'start') now.barged = talk.current!.interrupt()
        return
      }
      if (event.text) {
        now.nudges = 0
        void talk.current!.heard(event.text)
      } else if (now.barged && !latest.current.call.prefs.headphones && ++now.emptyBarges >= 2) {
        // 스피커 소리에 자꾸 끊기면 서하의 말이 끝난 뒤에 듣는다.
        now.halfDuplex = true
        setNotice('스피커 소리가 섞여서, 서하 말이 끝나면 들을게요. 헤드폰이면 아래에서 켜 주세요.')
      }
      now.barged = false
    },
  )
  useEffect(() => {
    let close: (() => void) | null = null
    let gone = false
    void openMic(prefs.micId, (pcm) => {
      const now = flags.current
      if (now.muted || now.ringing || (now.halfDuplex && talk.current!.speaking)) return
      if (latest.current.call.prefs.talkMode === 'ptt' && !now.holding) return
      uplink.current!.push(pcm)
    }).then((stop) => {
      if (gone) return stop()
      close = stop
      setMicError('')
      void navigator.mediaDevices.enumerateDevices()
        .then((all) => setDevices(all.filter((device) => device.kind === 'audioinput')))
    }, () => setMicError('마이크를 열 수 없어요. 연결과 Windows의 마이크 권한을 확인해 주세요.'))
    return () => {
      gone = true
      close?.()
    }
  }, [prefs.micId])

  // 누르고 말하기(스페이스), Esc 두 번으로 끊기.
  const hold = (on: boolean) => {
    if (flags.current.holding === on) return
    flags.current.holding = on
    setHolding(on)
    if (!on) uplink.current!.end()
  }
  useEffect(() => {
    let escaped = 0
    const down = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (performance.now() - escaped < 1500) void window.companion.call!.hangup()
        else setNotice('한 번 더 누르면 끊어요')
        escaped = performance.now()
      } else if (event.code === 'Space' && latest.current.call.prefs.talkMode === 'ptt') {
        event.preventDefault()
        if (!event.repeat) hold(true)
      }
    }
    const up = (event: KeyboardEvent) => { if (event.code === 'Space') hold(false) }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- ref만 쓴다.

  // 통화 시간과 침묵.
  useEffect(() => {
    const timer = setInterval(() => {
      setElapsed(Math.max(0, Math.floor((Date.now() - Date.parse(call.startedAt)) / 1000)))
      const now = flags.current
      const silent = performance.now() - now.quietAt
      if (!now.ringing && !now.userSpeaking && !talk.current!.busy && now.nudges < MAX_NUDGES
        && silent > SILENCE_MS * (now.nudges + 1)) {
        now.nudges += 1
        talk.current!.say('듣고 있어?')
      }
    }, 1000)
    return () => clearInterval(timer)
  }, [call.startedAt])

  useEffect(() => () => { player.current.stop() }, [])

  const place = state.presence.current?.place === 'shop' ? 'shop' : 'home'
  const hour = new Date().getHours()
  const light = hour >= 6 && hour < 17 ? 'day' : hour >= 17 && hour < 20 ? 'dusk' : 'night'
  const clock = `${String(Math.floor(elapsed / 60)).padStart(2, '0')}:${String(elapsed % 60).padStart(2, '0')}`
  const status = ringing ? '거는 중…' : micError ? '' : prefs.talkMode === 'ptt'
    ? (holding ? '듣는 중' : '스페이스를 누르고 말하세요') : muted ? '음소거' : '듣는 중'

  return (
    <main className="call" data-video={call.video || undefined} data-place={place} data-light={light}>
      <header>
        <h1>서하</h1>
        <p>{ringing ? status : clock}</p>
      </header>
      <Character video={call.video} state={latest} level={() => player.current.level()} />
      <p className="subtitle" aria-live="polite">{prefs.subtitles ? subtitle : ''}</p>
      {(micError || notice) && <p className="notice" role="status">{micError || notice}</p>}
      {!ringing && <p className="mode">{status}</p>}
      <footer>
        {prefs.talkMode === 'ptt' && (
          <button type="button" className="talk" aria-pressed={holding} onPointerDown={() => hold(true)}
            onPointerUp={() => hold(false)} onPointerLeave={() => hold(false)}>누르고 말하기</button>
        )}
        <div className="buttons">
          <button type="button" aria-pressed={muted} onClick={() => setMuted(!muted)}>음소거</button>
          <button type="button" aria-pressed={prefs.subtitles}
            onClick={() => void window.companion.call!.prefs({ subtitles: !prefs.subtitles })}>자막</button>
          <button type="button" className="hangup" onClick={() => void window.companion.call!.hangup()}>끊기</button>
        </div>
        <details>
          <summary>통화 설정</summary>
          <label>마이크
            <select value={prefs.micId} onChange={(event) => void window.companion.call!.prefs({ micId: event.target.value })}>
              <option value="">Windows 기본 마이크</option>
              {devices.filter((device) => device.deviceId !== 'default').map((device) => (
                <option key={device.deviceId} value={device.deviceId}>{device.label || '마이크'}</option>
              ))}
            </select>
          </label>
          <label><input type="checkbox" checked={prefs.headphones}
            onChange={(event) => {
              flags.current.halfDuplex = false
              flags.current.emptyBarges = 0
              void window.companion.call!.prefs({ headphones: event.target.checked })
            }} />헤드폰을 쓰고 있어요</label>
          <label><input type="checkbox" checked={prefs.talkMode === 'ptt'}
            onChange={(event) => void window.companion.call!.prefs({ talkMode: event.target.checked ? 'ptt' : 'open' })} />
            누르고 말하기</label>
        </details>
      </footer>
    </main>
  )
}

/** 음성 통화는 둥근 얼굴과 목소리 크기의 빛, 영상 통화는 상반신. 캐릭터가 없으면 글자. */
function Character({ video, state, level }: { video: boolean; state: { current: MainState }; level: () => number }) {
  const host = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    let renderer: AvatarRenderer | null = null
    let gone = false
    let frame = 0
    const glow = () => {
      host.current?.style.setProperty('--level', String(level()))
      frame = requestAnimationFrame(glow)
    }
    glow()
    void (async () => {
      const config = await window.companion.call!.config()
      if (!config.ok || !config.data.modelUrl || gone) return
      const director = new Director({ map: config.data.avatarMap ?? undefined })
      await loadCubismCore()
      const { startStage } = await import('../overlay/stage')
      const started = await startStage(canvas.current!, config.data.modelUrl, {
        map: config.data.avatarMap,
        host: host.current!,
        upper: video ? 0.46 : 0.34,
        passThrough: false,
        domHit: () => false,
        pressed: () => false,
        frame: (dt) => {
          const mouth = level()
          const { presence, overlay } = state.current
          return director.update(dt, { activity: presence.current?.activity ?? 'day_off', mood: overlay.mood,
            together: 'idle', listening: mouth === 0, thinking: false, speaking: mouth > 0, mouth, pointer: null })
        },
      })
      if (gone) return started.dispose()
      renderer = started
      const outfit = state.current.presence.current?.outfit
      const parts = outfit ? config.data.avatarMap?.outfits[outfit]?.parts : undefined
      if (parts) started.setParts(parts)
      setLoaded(true)
    })().catch((error: unknown) => console.error('call_stage_failed', error))
    return () => {
      gone = true
      cancelAnimationFrame(frame)
      renderer?.dispose()
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- 창마다 한 번만 만든다.

  return (
    <div className={video ? 'scene' : 'face'} ref={host}>
      <canvas ref={canvas} />
      {!loaded && <span aria-hidden="true">서</span>}
    </div>
  )
}
