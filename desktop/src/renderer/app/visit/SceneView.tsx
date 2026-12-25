/** 장면 화면(screens.md 5절): 배경, 물건, 먼지, 캐릭터, 말풍선 3개, 입력칸, 나가기. 창 전체를 덮는다. */
import { PRIMARY_ROOM, primaryRoom } from '../../../shared/rooms'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AvatarModel } from '../../../shared/avatar'
import type { EngineEvent } from '../../../shared/engine-types'
import type { MainState } from '../../../shared/ipc'
import type { PlaceState, Scene, SceneObject } from '../../../shared/visit'
import { useNames } from '../../shared/names'
import { mergeEvents, toMessages, turnStatus } from '../chat/timeline'
import { useReveal } from '../chat/useReveal'
import { Cat } from './Cat'
import { CatSprite } from './CatSprite'
import { SceneCharacter } from './SceneCharacter'
import { startAmbience, type Ambience } from './ambience'
import { LightLayers } from './LightLayers'
import { useParallax, usePrefersReducedMotion } from './motion'
import { awayText, backgroundFor, layersFor, outsideFor, timeLabel } from './scene'

const BUBBLES = 3
const REFRESH_MS = 30_000
/** "또 와"가 쓰는 중(약 0.8초)을 지나 읽힐 만큼 기다렸다 나간다. */
const FAREWELL_MS = 2400
const CAPTION_MS = 3500

export function SceneView({ scene, avatar, sessionId, base, state, leaving, onLeave }: {
  scene: Scene
  avatar: AvatarModel | null
  /** 들어올 때 연 방문 세션. */
  sessionId: string
  /** 들어오기 직전의 마지막 seq. 그 뒤의 말만 장면에 보인다. */
  base: number
  state: MainState
  /** 바깥(알림 누름 등)에서 나가라고 했다. */
  leaving: boolean
  onLeave: () => void
}) {
  const api = window.companion.visit!
  const conv = window.companion.conv!
  const { character } = useNames()
  const session = useRef(sessionId)
  const closed = useRef(false)
  const exiting = useRef(false)
  const [events, setEvents] = useState<EngineEvent[]>([])
  const [place, setPlace] = useState<PlaceState | null>(null)
  const [sky, setSky] = useState<string | null>(null)
  const [now, setNow] = useState(() => new Date())
  const [draft, setDraft] = useState('')
  const [notice, setNotice] = useState('')
  const [caption, setCaption] = useState('')
  const [petted, setPetted] = useState(0)
  const [out, setOut] = useState(false)
  /** 방문 중에 같이 있기를 불렀다. 캐릭터가 따라 나온다. */
  const [invited, setInvited] = useState(false)
  const reduced = usePrefersReducedMotion()
  const stageRef = useRef<HTMLDivElement>(null)
  useParallax(stageRef, !reduced)
  const ambience = useRef<Ambience | null>(null)

  useEffect(() => {
    const add = (fresh: EngineEvent[]) =>
      setEvents((previous) => mergeEvents(previous, fresh.filter((event) => event.seq > base)))
    const off = conv.onEvents((fresh, roomId) => {
      if (roomId !== PRIMARY_ROOM) return
      if (fresh.some((event) => event.type === 'visit.ended' && event.session_id === session.current)) {
        closed.current = true
        // 초대 때문에 끝났으면 같은 묶음에 invite.started가 온다(겹침 규칙, engine-api L9).
        if (fresh.some((event) => event.type === 'invite.started')) setInvited(true)
      }
      add(fresh)
    })
    // 화면이 뜨기 전에 온 인사도 놓치지 않는다.
    void conv.page(PRIMARY_ROOM, 20).then((result) => result.ok && add(result.data.events))
    return off
  }, [conv, base])

  // 엔진이 다시 떴으면 지난 세션은 닫혀 있다.
  const epoch = primaryRoom(state).conversation.sessionEpoch
  const firstEpoch = useRef(epoch)
  useEffect(() => {
    if (epoch !== firstEpoch.current) {
      closed.current = true
      setEvents([])
    }
  }, [epoch])

  const refresh = useCallback(async () => {
    setNow(new Date())
    const result = await api.request({ op: 'places' })
    if (!result.ok) return
    setPlace(result.data.places.find((item) => item.place === scene.place) ?? null)
    setSky(result.data.sky)
  }, [api, scene.place])
  useEffect(() => {
    void refresh()
    const timer = setInterval(() => void refresh(), REFRESH_MS)
    return () => clearInterval(timer)
  }, [refresh, primaryRoom(state).presence?.activity])
  useEffect(() => {
    if (!caption) return
    const timer = setTimeout(() => setCaption(''), CAPTION_MS)
    return () => clearTimeout(timer)
  }, [caption])

  /** 10분 넘게 조용해 닫힌 방문은 다음 행동 때 다시 연다. */
  const ensureSession = useCallback(async (): Promise<boolean> => {
    if (!closed.current) return true
    const result = await api.request({ op: 'enter', place: scene.place })
    if (!result.ok) {
      setNotice(result.error.userMessage)
      return false
    }
    session.current = result.data.sessionId
    closed.current = false
    return true
  }, [api, scene.place])

  const leave = useCallback(async () => {
    if (exiting.current) return
    exiting.current = true
    const result = closed.current ? null : await api.request({ op: 'leave', sessionId: session.current })
    setTimeout(() => setOut(true), result?.ok && result.data.farewell ? FAREWELL_MS : 0)
  }, [api])
  useEffect(() => {
    if (!out) return
    const timer = setTimeout(onLeave, 600)
    return () => clearTimeout(timer)
  }, [out, onLeave])
  useEffect(() => { if (leaving) void leave() }, [leaving, leave])
  // 통화를 시작하면 엔진이 방문을 끝낸다(engine-api L9). 장면은 바로 닫는다.
  const inCall = state.call.phase === 'active'
  useEffect(() => {
    if (!inCall) return
    closed.current = true
    exiting.current = true
    setOut(true)
  }, [inCall])
  useEffect(() => {
    if (!invited) return
    exiting.current = true      // 나가는 동안 누른 것으로 방문을 다시 열지 않는다.
    const timer = setTimeout(() => setOut(true), FAREWELL_MS)
    return () => clearTimeout(timer)
  }, [invited])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // 한글 조합 중의 Esc는 조합을 취소하는 것이지 나가는 것이 아니다.
      if (event.key === 'Escape' && !event.isComposing) void leave()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [leave])

  async function press(object: SceneObject) {
    if (exiting.current) return
    const verb = object.actor === 'cat' && object.verbs.includes('pet') ? 'pet' : object.verbs[0]!
    if (object.actor === 'cat') setPetted((count) => count + 1)
    setNotice('')
    if (!(await ensureSession())) return
    let result = await api.request({ op: 'act', sessionId: session.current, object: object.id, verb })
    if (!result.ok && result.error.detail === 'unknown_session') {
      closed.current = true
      if (!(await ensureSession())) return
      result = await api.request({ op: 'act', sessionId: session.current, object: object.id, verb })
    }
    if (!result.ok) setNotice(result.error.userMessage)
    // 캐릭터가 대답할 수 없으면 물건 설명만 보인다.
    else setCaption(result.data.reacts ? '' : `${object.name} · ${object.desc}`)
  }

  async function say() {
    const text = draft.trim()
    if (!text || exiting.current) return
    setNotice('')
    if (!(await ensureSession())) return
    setDraft('')
    const result = await api.request({ op: 'say', place: scene.place, text, messageId: crypto.randomUUID() })
    if (!result.ok) {
      setDraft(text)
      setNotice(result.error.userMessage)
    }
  }

  const talk = useMemo(() => events.filter((event) => event.channel === 'visit'), [events])
  const messages = useMemo(() => toMessages(talk), [talk])
  const status = useMemo(() => turnStatus(talk), [talk])
  const { visible, revealing } = useReveal(messages, true, base)
  const shown = visible.slice(-BUBBLES)
  const speaking = revealing || status.running
  const light = place?.light ?? 'day'
  const background = backgroundFor(scene, light)
  const layers = layersFor(scene, light)
  const outsideImage = outsideFor(scene, light)
  const raining = sky === 'rain' && scene.rain
  const volume = state.overlay.volume
  // 장소 소리: 들어와 있는 동안만. 음량은 설정을 따르고 비는 날씨를 따른다.
  useEffect(() => {
    const started = startAmbience(scene.place, { volume, raining })
    ambience.current = started
    return () => { started?.stop(); ambience.current = null }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 음량·비는 아래에서 부드럽게 바꾼다.
  }, [scene.place])
  useEffect(() => ambience.current?.setVolume(volume), [volume])
  useEffect(() => ambience.current?.setRain(raining), [raining])
  const outfit = primaryRoom(state).presence?.outfit ?? (scene.place === 'shop' ? 'shop' : 'home')
  const away = place !== null && !place.present
  const [width, height] = scene.size

  return (
    <div className={`scene${out ? ' out' : ''}`} role="dialog" aria-label={`${scene.name} 장면`} data-testid="scene"
      data-light={place?.light ?? ''} data-place={scene.place}>
      {/* 배경 비율을 지키며 창을 덮는다. 물건 자리는 이 상자에 대한 비율이다. */}
      <div ref={stageRef} className="stage" data-layered={layers ? 'true' : 'false'}
        style={{ aspectRatio: `${width} / ${height}`, width: `max(100vw, ${(100 * width) / height}vh)` }}>
        <div className="world">
          {layers ? (
            <>
              <img key={`b-${layers.back}`} className="layer back" src={layers.back} alt="" />
              <img key={`m-${layers.mid}`} className="layer mid" src={layers.mid} alt="" />
            </>
          ) : background && <img key={background} className="backdrop" src={background} alt="" />}
          {place?.morning && light === 'day' && <div className="light morning" />}
          <div className="mid-group">
            <LightLayers scene={scene} light={light} raining={raining} reduced={reduced} />
            {place?.present && (
              <>
                <SceneCharacter scene={scene} outfit={outfit} asleep={place.asleep} speaking={revealing}
                  label={place.label} avatar={avatar} presence={primaryRoom(state).presence} />
              </>
            )}
          </div>
          {layers && <img key={`f-${layers.front}`} className="layer front" src={layers.front} alt="" />}
        </div>
        <div className="mid-group hotspots">
          {scene.objects.map((object) => {
            const [x, y, w, h] = object.rect
            if (object.actor === 'cat' && object.sprite) {
              return <CatSprite key={object.id} object={object} sprite={object.sprite} petted={petted} onPress={() => void press(object)} />
            }
            return (
              <button key={object.id} type="button" className="hotspot" data-object={object.id}
                style={{ left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%` }}
                aria-label={object.name} onClick={() => void press(object)}>
                {object.actor === 'cat' ? <Cat image={object.image} petted={petted} />
                  : object.image && <img src={object.image} alt="" />}
                <span className="tag" aria-hidden="true">{object.name}</span>
              </button>
            )
          })}
        </div>
      </div>
      <div className="door" aria-hidden="true"><i /><i /></div>
      <div className="outside" aria-hidden="true" data-light={light} data-place={scene.place} data-image={outsideImage ? 'yes' : 'no'}
        style={outsideImage ? { backgroundImage: `url("${outsideImage}")` } : undefined} />

      <div className="scene-bar">
        <button type="button" onClick={() => void leave()}>← 나가기</button>
        <span data-testid="scene-title">{scene.name} · {timeLabel(now)}{sky === 'rain' ? ' · 비' : ''}</span>
      </div>

      <div className="scene-talk">
        {caption && <p className="caption" role="status">{caption}</p>}
        {notice && <p className="caption" role="alert">{notice}</p>}
        {status.failed && <p className="caption" role="alert">{character}의 답을 만들지 못했어요.</p>}
        <ul className="scene-bubbles" aria-live="polite">
          {shown.map((message) => (
            <li key={message.key} className={message.from}>
              {message.from === 'seoha' && <span className="who">{character}</span>}{message.text}
            </li>
          ))}
          {speaking && <li className="seoha typing" data-testid="scene-typing">…</li>}
          {invited && <li className="seoha" data-testid="scene-along"><span className="who">{character}</span>같이 갈게</li>}
        </ul>
        <form className="scene-input" onSubmit={(event) => { event.preventDefault(); void say() }}>
          <input value={draft} maxLength={4000} aria-label="말하기" disabled={away} autoFocus
            placeholder={away ? awayText(place, character) : '말하기…'} onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault() }} />
          <button type="submit" className="primary" disabled={away || !draft.trim()}>보내기</button>
        </form>
      </div>
    </div>
  )
}
