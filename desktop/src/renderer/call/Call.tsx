/** 통화 창: 음성·영상, 듣기와 끼어들기, 자막, 마이크 선택(screens.md 3절). */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { AvatarModel } from '../../shared/avatar'
import type { EngineEvent } from '../../shared/engine-types'
import { HEARD_ERROR_TEXT, type Heard } from '../../shared/call'
import type { MainState } from '../../shared/ipc'
import { Player } from '../audio/player'
import { AvatarFrame } from '../character/AvatarFrame'
import { moodKey } from '../character/parts'
import { useMainState } from '../shared/useCompanion'
import { fillName, josa } from '../../shared/names'
import type { CharacterLines } from '../../shared/lines'
import { blankRoom, characterOf, toneOf, type Room } from '../../shared/rooms'
import { NamesContext } from '../shared/names'
import { Avatar } from '../shared/ui/Avatar'
import { Button } from '../shared/ui/Button'
import { Select, Switch } from '../shared/ui/controls'
import { Loading } from '../shared/ui/Pane'
import { SettingRow } from '../shared/ui/Rows'
import { Key } from './Key'
import { Closing } from './closing'
import { openMic, tone } from './sound'
import { Talk } from './talk'
import { Uplink } from './uplink'

/** 말이 없으면 캐릭터가 먼저 묻는다. */
const SILENCE_MS = 8000
const MAX_NUDGES = 2

const clockText = (seconds: number) => `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`

export function Call() {
  const state = useMainState()
  const character = state?.app.characterName
  useEffect(() => { if (character) document.title = `${josa(character, '과/와')} 통화` }, [character])
  // 끝난 뒤에는 상태에 누구와의 통화였는지 남지 않아 마지막 값을 적어 둔다.
  const last = useRef<{ room: Room; seconds: number } | null>(null)
  const tick = useCallback((seconds: number) => { if (last.current) last.current.seconds = seconds }, [])
  if (!state) return <main className="call"><Loading>연결 중…</Loading></main>
  if (state.call.phase !== 'active') {
    const ended = last.current
    return (
      <main className="call ended" role="status">
        {ended && <Avatar src={ended.room.face} name={ended.room.name} tone={toneOf(ended.room.characterId)} size={96} />}
        {ended && <h1>{ended.room.name}</h1>}
        <p>통화가 끝났어요{ended && ended.seconds > 0 ? ` · ${clockText(ended.seconds)}` : ''}</p>
      </main>
    )
  }
  const room = callRoom(state)
  last.current = { room, seconds: last.current?.seconds ?? 0 }
  return (
    <NamesContext value={{ character: room.name, app: state.app.appName, tone: toneOf(room.characterId) }}>
      <Live key={state.call.sessionId} state={state} onTick={tick} />
    </NamesContext>
  )
}

/** 지금 통화 중인 친구의 방. */
const callRoom = (state: MainState): Room =>
  state.rooms[state.call.roomId] ?? blankRoom(characterOf(state.call.roomId))

function Live({ state, onTick }: { state: MainState; onTick: (seconds: number) => void }) {
  const call = state.call
  const prefs = call.prefs
  const latest = useRef(state)
  latest.current = state
  const line = (key: Exclude<keyof CharacterLines, 'suggestions'>) =>
    fillName(callRoom(latest.current).lines[key], callRoom(latest.current).name)

  const [ringing, setRinging] = useState(call.direction === 'out')
  const [subtitle, setSubtitle] = useState('')
  const [muted, setMuted] = useState(false)
  const [holding, setHolding] = useState(false)
  const [options, setOptions] = useState(false)
  const optionsOpen = useRef(false)
  optionsOpen.current = options
  const [micError, setMicError] = useState('')
  const [notice, setNotice] = useState('')
  const [away, setAway] = useState(false)
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [elapsed, setElapsed] = useState(0)
  const flags = useRef({ muted: false, holding: false, halfDuplex: false, userSpeaking: false, barged: false,
    emptyBarges: 0, quietAt: performance.now(), nudges: 0, ringing: call.direction === 'out', away: false, ending: false })
  flags.current.muted = muted
  flags.current.ringing = ringing

  const player = useRef(new Player())
  const playing = useRef<{ finish: () => void; text: string; streaming: boolean } | null>(null)
  const talk = useRef<Talk | null>(null)
  talk.current ??= new Talk({
    speak: (text, onStart) => new Promise<void>((resolve) => {
      const audio = player.current
      const streamId = crypto.randomUUID()
      const { overlay } = latest.current
      const presence = callRoom(latest.current).presence
      audio.volume = overlay.volume
      // 자다가 받은 전화는 느리게 말한다.
      audio.speed = overlay.speed * (presence?.awake === false ? 0.92 : 1)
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
      const result = await window.companion.conv!.send(call.roomId, text, crypto.randomUUID(), 'call')
      if (!result.ok) setNotice(result.error.userMessage)
    },
    cancel: async (spoken) => {
      await window.companion.call!.interrupt(spoken)
    },
    subtitle: setSubtitle,
    quiet: () => { flags.current.quietAt = performance.now() },
  })

  // 캐릭터의 답(통화 채널만).
  useEffect(() => {
    const since = Date.parse(call.startedAt) - 2000
    const onEvents = (events: EngineEvent[], roomId: string) => {
      if (roomId !== call.roomId) return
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
          if (event.code !== 'interrupted') setNotice('답장을 불러오지 못했어요.')
        }
      }
    }
    const offEvents = window.companion.conv!.onEvents(onEvents)
    const offDelta = window.companion.conv!.onDelta((delta, roomId) => {
      if (roomId === call.roomId && delta.channel === 'call') talk.current!.feed(delta.turn_id, delta.attempt, delta.messages, false)
    })
    return () => {
      offEvents()
      offDelta()
    }
  }, [call.startedAt, call.roomId])

  // 전화를 건 쪽이면 신호음 뒤에 받는다. 자고 있으면 더 늦게 받는다.
  useEffect(() => {
    if (call.direction === 'in') {
      talk.current!.say(line('call_incoming'))
      return
    }
    const presence = callRoom(latest.current).presence
    const asleep = presence?.awake === false
    const busy = !asleep && (presence?.busy ?? 0) >= 2
    const stop = tone([440, 480], 2, 0.05)
    let back: ReturnType<typeof setTimeout> | undefined
    const timer = setTimeout(() => {
      stop()
      setRinging(false)
      if (!busy) return void talk.current!.say(line(asleep ? 'call_answer_asleep' : 'call_answer'))
      talk.current!.say(line('call_hold'))
      flags.current.away = true
      setAway(true)
      back = setTimeout(() => {
        flags.current.away = false
        flags.current.quietAt = performance.now()
        setAway(false)
        talk.current!.say(line('call_hold_done'))
      }, 5000 + Math.random() * 4000)
    }, asleep ? 6000 + Math.random() * 2000 : 2000 + Math.random() * 2000)
    return () => {
      clearTimeout(timer)
      clearTimeout(back)
      stop()
    }
  }, [call.direction])

  // 밤 늦게는 캐릭터가 먼저 마무리한다. 끝인사가 다 들리면 끊는다.
  const closing = useRef(new Closing())
  const goodbye = () => {
    flags.current.ending = true
    talk.current!.say(line('call_bye'))
  }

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
      if (event.type === 'pending') return
      if (event.type === 'vad') {
        now.userSpeaking = event.state === 'start'
        if (event.state === 'start') now.barged = talk.current!.interrupt()
        return
      }
      if (event.text) {
        now.nudges = 0
        const seconds = Date.now() - Date.parse(latest.current.call.startedAt)
        if (closing.current.heard(event.text, seconds) === 'bye') return goodbye()
        void talk.current!.heard(event.text)
      } else if (now.barged && !latest.current.call.prefs.headphones && ++now.emptyBarges >= 2) {
        // 스피커 소리에 자꾸 끊기면 캐릭터의 말이 끝난 뒤에 듣는다.
        now.halfDuplex = true
        setNotice(`스피커 소리가 섞여 상대의 말이 끝난 후 인식해요. 헤드폰을 쓰고 있다면 설정에서 헤드폰 사용을 켜 주세요.`)
      }
      now.barged = false
      if (event.error) setNotice(HEARD_ERROR_TEXT[event.error])
    },
  )
  useEffect(() => {
    let close: (() => void) | null = null
    let gone = false
    void openMic(prefs.micId, (pcm) => {
      const now = flags.current
      if (now.muted || now.ringing || now.away || now.ending
        || (now.halfDuplex && talk.current!.speaking)) return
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

  // 눌러서 말하기(스페이스), Esc 두 번으로 끊기.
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
        if (optionsOpen.current) return setOptions(false) // 설정 판부터 닫는다.
        if (performance.now() - escaped < 1500) void window.companion.call!.hangup()
        else setNotice('한 번 더 누르면 통화가 종료돼요')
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
      if (now.ending) {
        if (!talk.current!.busy) void window.companion.call!.hangup()
        return
      }
      const quiet = !now.ringing && !now.away && !now.userSpeaking && !talk.current!.busy
      const step = closing.current.tick(performance.now(), Date.now() - Date.parse(call.startedAt),
        callRoom(latest.current).presence?.awake === false, quiet)
      if (step === 'ask') return void talk.current!.say(line('call_closing'))
      if (step === 'bye') return goodbye()
      if (quiet && !closing.current.active && now.nudges < MAX_NUDGES
        && silent > SILENCE_MS * (now.nudges + 1)) {
        now.nudges += 1
        talk.current!.say(line('call_nudge'))
      }
    }, 1000)
    return () => clearInterval(timer)
  }, [call.startedAt])

  useEffect(() => () => { player.current.stop() }, [])

  const place = callRoom(state).presence?.place === 'shop' ? 'shop' : 'home'
  const hour = new Date().getHours()
  const light = hour >= 6 && hour < 17 ? 'day' : hour >= 17 && hour < 20 ? 'dusk' : 'night'
  const clock = clockText(elapsed)
  useEffect(() => onTick(elapsed), [elapsed, onTick])
  const status = away ? `${josa(callRoom(state).name, '이/가')} 잠깐 자리를 비웠어요` : micError ? '' : prefs.talkMode === 'ptt'
    ? (holding ? '듣는 중' : '스페이스바를 누르고 말하세요') : muted ? '음소거' : '듣는 중'

  return (
    <main className="call" data-video={call.video || undefined} data-place={place} data-light={light}>
      <header>
        <h1>{callRoom(state).name}</h1>
        <p>{ringing ? '연결 중…' : [clock, status].filter(Boolean).join(' · ')}</p>
      </header>
      <Character video={call.video} state={state} level={() => player.current.level()} />
      <p className="subtitle" aria-live="polite">{prefs.subtitles ? subtitle : ''}</p>
      <p className="notice" role="status">{micError || notice}</p>
      <footer>
        {options && (
          <div className="sheet" role="group" aria-label="통화 설정">
            <SettingRow name="마이크">
              <Select value={prefs.micId} onChange={(micId) => void window.companion.call!.prefs({ micId })} options={[
                { value: '', label: 'Windows 기본 마이크' },
                ...devices.filter((device) => device.deviceId !== 'default')
                  .map((device) => ({ value: device.deviceId, label: device.label || '마이크' })),
              ]} />
            </SettingRow>
            <SettingRow name="헤드폰 사용" desc="상대가 말하는 중에도 내 음성을 인식해요.">
              <Switch checked={prefs.headphones} onChange={(headphones) => {
                flags.current.halfDuplex = false
                flags.current.emptyBarges = 0
                void window.companion.call!.prefs({ headphones })
              }} />
            </SettingRow>
            <SettingRow name="눌러서 말하기" desc="스페이스바를 누르는 동안만 음성을 인식해요.">
              <Switch checked={prefs.talkMode === 'ptt'}
                onChange={(ptt) => void window.companion.call!.prefs({ talkMode: ptt ? 'ptt' : 'open' })} />
            </SettingRow>
          </div>
        )}
        {prefs.talkMode === 'ptt' && (
          <Button large className="talk" aria-pressed={holding} onPointerDown={() => hold(true)}
            onPointerUp={() => hold(false)} onPointerLeave={() => hold(false)}>눌러서 말하기</Button>
        )}
        <div className="keys">
          <Key icon={muted ? 'mic-off' : 'mic'} text={muted ? '음소거됨' : '음소거'} label="음소거" pressed={muted} onClick={() => setMuted(!muted)} />
          <Key icon="captions" text="자막" pressed={prefs.subtitles}
            onClick={() => void window.companion.call!.prefs({ subtitles: !prefs.subtitles })} />
          <Key icon="settings" text="설정" expanded={options} onClick={() => setOptions(!options)} />
          <Key icon="phone-off" text="통화 종료" kind="end" onClick={() => void window.companion.call!.hangup()} />
        </div>
      </footer>
    </main>
  )
}

/**
 * 음성 통화는 둥근 얼굴과 목소리 크기의 빛, 영상 통화는 장소 배경 위의 상반신.
 * Live2D는 아바타 전용 문서를 틀로 넣고(r0-decisions 2절), 뜨기 전이나 팩에 모델이 없으면 글자를 둔다.
 */
function Character({ video, state, level }: { video: boolean; state: MainState; level: () => number }) {
  const host = useRef<HTMLDivElement>(null)
  const [model, setModel] = useState<AvatarModel | null>(null)
  const [live, setLive] = useState(false)
  const [mouth, setMouth] = useState(0)

  useEffect(() => {
    void window.companion.call!.config().then((result) => {
      if (result.ok && result.data.modelUrl) {
        setModel({ modelUrl: result.data.modelUrl, avatarMap: result.data.avatarMap })
      }
    })
  }, [state.pack.rev])
  useEffect(() => {
    let frame = 0
    const follow = () => {
      const value = level()
      host.current?.style.setProperty('--level', String(value))
      setMouth(Math.round(Math.min(1, Math.max(0, value)) * 20) / 20)
      frame = requestAnimationFrame(follow)
    }
    follow()
    return () => cancelAnimationFrame(frame)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- level은 ref만 읽는다.

  const presence = callRoom(state).presence
  return (
    <div className={video ? 'scene' : 'face'} ref={host} data-live={live} data-tone={toneOf(callRoom(state).characterId)}>
      {!live && (callRoom(state).face
        ? <img className="photo" src={callRoom(state).face!} alt="" draggable={false} />
        : <span aria-hidden="true">{Array.from(callRoom(state).name)[0]}</span>)}
      {model && (
        <div className="avatar">
          <AvatarFrame key={model.modelUrl} model={model} onReady={setLive}
            state={{ activity: presence?.activity ?? 'day_off', mood: moodKey(presence?.mood), together: 'idle',
              outfit: presence?.outfit ?? null, props: [] }}
            speech={{ speaking: mouth > 0, listening: mouth === 0, thinking: false, level: mouth }} />
        </div>
      )}
    </div>
  )
}
