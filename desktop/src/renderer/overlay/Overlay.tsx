/** 같이 있기 창: 캐릭터(층 합성), 말풍선, 입력칸, 목소리(screens.md 6절, m2-overlay-design.md 2절). */
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { EngineDelta, EngineEvent } from '../../shared/engine-types'
import type { MainState, OverlayConfig } from '../../shared/ipc'
import { Player } from '../audio/player'
import type { AvatarRenderer } from '../character/contract'
import { Director } from '../character/director'
import { partsFor } from '../character/parts'
import { useMainState } from '../shared/useCompanion'
import { loadCubismCore } from './core'
import { SentenceFeeder } from './sentences'
import { TalkButton } from './TalkButton'
import { Speaker, type Bubble } from './speaker'

const DRAG_PX = 5
const HINT = '두 번 누르면 말을 걸 수 있어요 · Ctrl+Alt+Space'

interface Failure {
  turnId: string
  attempt: number
  needsSettings: boolean
}

export function Overlay() {
  const state = useMainState()
  const canvas = useRef<HTMLCanvasElement>(null)
  const stage = useRef<AvatarRenderer | null>(null)
  const director = useRef<Director | null>(null)
  const player = useRef(new Player())
  const speaker = useRef<Speaker | null>(null)
  const latest = useRef<MainState | null>(null)
  const pointer = useRef<{ x: number; y: number } | null>(null)
  const flap = useRef({ until: 0 })
  const press = useRef<{ x: number; y: number; dragging: boolean } | null>(null)
  const flags = useRef({ typing: false, thinking: false })
  const input = useRef<HTMLTextAreaElement>(null)

  const [config, setConfig] = useState<OverlayConfig | null>(null)
  const [bubble, setBubble] = useState<Bubble | null>(null)
  const [notice, setNotice] = useState('')
  const [failure, setFailure] = useState<Failure | null>(null)
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [followUp, setFollowUp] = useState(false)
  latest.current = state

  speaker.current ??= new Speaker({
    voiceReady: () => latest.current?.voice.phase === 'ready',
    sound: (text, onStart) => sound(text, onStart),
    stopSound: () => {
      void window.companion.voice!.stop()
      player.current.stop()
      cancelSound.current?.()
    },
    flap: (ms) => { flap.current.until = performance.now() + ms },
    show: setBubble,
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  })

  const cancelSound = useRef<(() => void) | null>(null)
  function sound(text: string, onStart: () => void): Promise<boolean> {
    const streamId = crypto.randomUUID()
    const audio = player.current
    audio.volume = latest.current?.overlay.volume ?? 0.8
    audio.speed = latest.current?.overlay.speed ?? 1
    audio.begin()
    return new Promise((resolve) => {
      let started = false
      const finish = (ok: boolean) => {
        offChunk()
        offEnd()
        cancelSound.current = null
        resolve(ok)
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
        offChunk()
        offEnd()
        void audio.finished().then(() => finish(started && !end.error))
      })
      cancelSound.current = () => finish(false)
      void window.companion.voice!.say(streamId, text)
    })
  }

  // 설정은 한 번만 읽는다. 팩이 바뀌면 메인이 이 페이지를 새로 읽는다(같은 캔버스에는 무대를 다시 만들 수 없다).
  useEffect(() => {
    void window.companion.overlay!.config().then((result) => { if (result.ok) setConfig(result.data) })
  }, [])

  const modelUrl = config?.modelUrl ?? null
  useEffect(() => {
    if (!config) return
    if (!modelUrl) {
      setNotice('캐릭터 팩이 없어요. 서재 > 캐릭터에서 골라 주세요.')
      return
    }
    let cancelled = false
    director.current = new Director({ map: config.avatarMap ?? undefined })
    void (async () => {
      try {
        await loadCubismCore()
        const { startStage } = await import('./stage')
        const renderer = await startStage(canvas.current!, modelUrl, {
          mode: 'overlay',
          map: config.avatarMap,
          domHit: (x, y) => !!document.elementFromPoint(x, y)?.closest('[data-hit]'),
          pressed: () => !!press.current,
          frame: (dt) => {
            const now = latest.current
            const speaking = !!speaker.current?.speaking
            const level = player.current.level()
            // 소리가 없으면 음절처럼 여닫는다.
            const mouth = level > 0 ? level
              : performance.now() < flap.current.until ? Math.abs(Math.sin(performance.now() / 90)) * 0.6 : 0
            return director.current!.update(dt, {
              activity: now?.presence.current?.activity ?? 'day_off',
              mood: now?.overlay.mood ?? 'neutral',
              together: now?.overlay.activity ?? 'idle',
              listening: flags.current.typing || now?.call.phase === 'active',
              thinking: flags.current.thinking && !speaking,
              speaking, mouth, pointer: pointer.current,
            })
          },
        })
        if (cancelled) return renderer.dispose()
        stage.current = renderer
        setNotice('')
      } catch (error) {
        console.error('overlay_stage_failed', error)
        setNotice('캐릭터를 불러오지 못했어요.')
      }
    })()
    return () => {
      cancelled = true
      stage.current?.dispose()
      stage.current = null
    }
  }, [config, modelUrl])

  // 옷과 소품.
  const outfit = state?.overlay.outfit === 'auto' ? state.presence.current?.outfit : state?.overlay.outfit
  const props = state?.presence.current?.props.join(',') ?? ''
  const reading = state?.overlay.activity === 'focus'
  useEffect(() => {
    const map = config?.avatarMap
    if (!map || !stage.current) return
    stage.current.setParts(partsFor(map, outfit, reading ? ['book'] : props.split(',')))
  }, [config, outfit, props, reading, notice])

  // 확정된 말과 흐르는 초안.
  useEffect(() => {
    const since = Date.now() - 2000
    const feeder = new SentenceFeeder()
    const speak = (turn: string, index: number, text: string, final: boolean) => {
      const key = `${turn}:${index}`
      // 소리가 없으면 확정된 말만 바로 보여 준다.
      if (!final && latest.current?.voice.phase !== 'ready') return
      for (const sentence of feeder.take(key, text, final)) speaker.current!.say(key, sentence)
    }
    const onEvents = (events: EngineEvent[]) => {
      for (const event of events) {
        if (Date.parse(event.at) < since || event.channel === 'call') continue
        if (event.type === 'turn.started') {
          flags.current.thinking = true
          setFailure(null)
        } else if (event.type === 'reply.completed' || event.type === 'proactive.sent') {
          flags.current.thinking = false
          if (event.redacted) continue
          if (event.type === 'proactive.sent') director.current?.react('wave')
          const turn = event.type === 'proactive.sent' ? `proactive-${event.seq}` : event.turn_id!
          const messages = event.messages?.map((message) => message.text) ?? [event.text ?? '']
          messages.forEach((text, index) => speak(turn, index, text, true))
          setFollowUp(false)
        } else if (event.type === 'turn.failed') {
          flags.current.thinking = false
          setFailure({ turnId: event.turn_id!, attempt: event.attempt!,
            needsSettings: ['auth_failed', 'missing_api_key', 'model_not_found', 'quota_exceeded', 'daily_call_limit_reached']
              .includes(event.detail_code ?? '') })
        }
      }
    }
    const offEvents = window.companion.conv!.onEvents(onEvents)
    const offDelta = window.companion.conv!.onDelta((delta: EngineDelta) =>
      delta.channel !== 'call' && delta.messages.forEach((text, index) => speak(delta.turn_id, index, text, false)))
    return () => {
      offEvents()
      offDelta()
    }
  }, [])

  // 미루기와 말풍선 감추기.
  const suppressed = !!state?.overlay.suppressed
  // 통화 중에는 "통화 중" 자세로 있고, 말풍선과 목소리는 미룬다(engine-api L9).
  const inCall = state?.call.phase === 'active'
  useEffect(() => { speaker.current!.setHeld(open || suppressed || inCall) }, [open, suppressed, inCall])
  useEffect(() => { if (inCall) speaker.current!.hush() }, [inCall])
  useEffect(() => { speaker.current!.setBubbleHidden(!!state?.overlay.appWatching) }, [state?.overlay.appWatching])
  useEffect(() => { if (suppressed) speaker.current!.hush() }, [suppressed])
  const voicePhase = state?.voice.phase
  useEffect(() => { if (voicePhase !== 'ready') speaker.current!.hush() }, [voicePhase])

  // 처음 부를 때의 인사, 돌려보낼 때의 인사, 같이 하기의 끝.
  const greet = state?.overlay.greet ?? 0
  useEffect(() => {
    if (!greet) return
    speaker.current!.say('greet', '왔어.')
    speaker.current!.say('hint', HINT)
  }, [greet])
  const leaving = state?.overlay.leaving
  useEffect(() => {
    if (!leaving) return
    speaker.current!.close()
    speaker.current!.setHeld(false)
    speaker.current!.say('bye', leaving === 'visit' ? '가게에 갔어.' : '갈게.')
  }, [leaving])
  const together = state?.overlay.activity
  const previous = useRef(together)
  useEffect(() => {
    if (previous.current === 'focus' && together === 'idle') {
      director.current?.react('stretch')
      speaker.current!.say(`done-${Date.now()}`, '다 했다. 수고했어.')
    }
    previous.current = together
  }, [together])

  // 입력칸: 단축키·메뉴·두 번 누르기.
  const request = state?.overlay.inputRequest ?? 0
  const handled = useRef<number | null>(null)
  useEffect(() => {
    if (!state) return
    // 창이 뜨기 전에 누른 단축키도 처리한다.
    if (handled.current === request) return
    const first = handled.current === null && request === 0
    handled.current = request
    if (!first) setOpen((value) => !value)
  }, [request, state])
  const focused = useRef(false)
  useEffect(() => {
    flags.current.typing = open
    // 열었던 적이 없으면 포커스를 건드리지 않는다.
    if (!open && !focused.current) return
    focused.current = open
    void window.companion.overlay!.input(open).then(() => { if (open) input.current?.focus() })
  }, [open])

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (speaker.current!.speaking) speaker.current!.hush()
      else {
        speaker.current!.close()
        setFailure(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const submit = async (spoken?: string) => {
    const text = (spoken ?? draft).trim()
    if (!text || !state?.conversation.connected) return
    const busy = flags.current.thinking || speaker.current!.speaking
    setDraft('')
    setOpen(false)
    setFollowUp(busy)
    flags.current.thinking = true
    director.current?.touch()
    const result = await window.companion.conv!.send(text, crypto.randomUUID(), 'overlay')
    if (!result.ok) {
      flags.current.thinking = false
      setDraft(text)
      setOpen(true)
      setNotice(result.error.userMessage)
    }
  }

  const onInputKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      setOpen(false)
    } else if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void submit()
    }
  }

  const onPointerDown = (event: PointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0 || !stage.current?.hitTest(event.clientX, event.clientY)) return
    event.currentTarget.setPointerCapture(event.pointerId)
    press.current = { x: event.screenX, y: event.screenY, dragging: false }
  }
  const onPointerMove = (event: PointerEvent<HTMLCanvasElement>) => {
    pointer.current = { x: Math.max(-1, Math.min(1, (event.clientX - window.innerWidth / 2) / (window.innerWidth / 2))),
      y: Math.max(-1, Math.min(1, (window.innerHeight * 0.4 - event.clientY) / (window.innerHeight / 2))) }
    const held = press.current
    if (!held) return
    if (!held.dragging && Math.hypot(event.screenX - held.x, event.screenY - held.y) < DRAG_PX) return
    if (!held.dragging) {
      held.dragging = true
      void window.companion.overlay!.drag('start')
    }
    void window.companion.overlay!.drag('move')
  }
  const onPointerUp = (event: PointerEvent<HTMLCanvasElement>) => {
    const held = press.current
    press.current = null
    if (!held) return
    if (held.dragging) {
      void window.companion.overlay!.drag('end')
      return
    }
    // 누르기: 말하는 중이면 조용히, 아니면 부위 반응. 엔진에는 보내지 않는다.
    director.current?.touch()
    if (speaker.current!.speaking) return speaker.current!.hush()
    const part = stage.current?.hitTest(event.clientX, event.clientY)
    if (part && !stage.current?.playMotion(part)) director.current?.react(part)
  }

  const connected = !!state?.conversation.connected
  const warming = connected && state?.engine.phase === 'warming'
  // 듣기 모델이 올라온 때에만 보인다.
  const canTalk = connected && !inCall && !open && state.voice.phase === 'ready' && state.voice.tier === 'full'
    && !!state.voice.listen
  const status = !state ? '' : !connected ? '다시 연결하는 중이에요' : warming ? '첫 답이 조금 늦을 수 있어요' : ''

  return (
    <div className="stage" data-leaving={leaving || undefined}>
      <canvas ref={canvas} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
        onPointerLeave={() => { pointer.current = null }}
        onDoubleClick={(event) => stage.current?.hitTest(event.clientX, event.clientY) && setOpen(true)}
        onContextMenu={(event) => {
          event.preventDefault()
          void window.companion.overlay!.menu()
        }}
        onWheel={(event) => {
          if (event.ctrlKey && state) void window.companion.overlay!.setScale(state.overlay.scale + (event.deltaY < 0 ? 0.05 : -0.05))
        }} />
      <div className="top">
        {bubble && (
          <div className="bubble" data-hit data-pinned={bubble.pinned || undefined} role="status"
            onMouseEnter={() => speaker.current!.hover(true)} onMouseLeave={() => speaker.current!.hover(false)}>
            <p onClick={() => speaker.current!.togglePin()}>{bubble.text}</p>
            <button type="button" aria-label="말풍선 닫기" onClick={() => speaker.current!.close()}>×</button>
            {bubble.text.length > 90 && (
              <button type="button" className="link" onClick={() => void window.companion.overlay!.openApp()}>앱에서 보기</button>
            )}
          </div>
        )}
        {!bubble && state?.conversation.typing && !state.overlay.appWatching && (
          <div className="bubble thinking" aria-label="생각하는 중">···</div>
        )}
      </div>
      <div className="bottom">
        {failure && (
          <div className="band" data-hit>
            <span>답을 만들지 못했어요</span>
            <button type="button" onClick={() => {
              void window.companion.conv!.retry(failure.turnId, failure.attempt)
              setFailure(null)
            }}>다시 시도</button>
            {failure.needsSettings && <button type="button" onClick={() => void window.companion.overlay!.openApp()}>설정 열기</button>}
          </div>
        )}
        {(status || notice) && <div className="band" data-hit>{status || notice}</div>}
        {followUp && <div className="band">이어서 들을게</div>}
        {inCall && <div className="band" data-testid="overlay-in-call">📱 통화 중</div>}
        {canTalk && (
          <TalkButton micId={state.call.prefs.micId} onStart={() => speaker.current!.hush()}
            onText={(text) => void submit(text)} onError={setNotice} />
        )}
        {open && (
          <div className="input" data-hit>
            <textarea ref={input} value={draft} rows={Math.min(4, draft.split('\n').length)} maxLength={4000}
              placeholder="서하에게 말하기" aria-label="서하에게 말하기"
              onChange={(event) => setDraft(event.target.value)} onKeyDown={onInputKey}
              onBlur={() => setOpen(false)} />
          </div>
        )}
      </div>
    </div>
  )
}
