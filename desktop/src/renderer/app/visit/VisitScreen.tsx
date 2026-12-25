/** 장소 고르기(screens.md 5절). 고르면 방문 세션을 열고 장면으로 넘긴다. */
import { primaryRoom } from '../../../shared/rooms'
import { useCallback, useEffect, useState } from 'react'
import type { MainState } from '../../../shared/ipc'
import { josa } from '../../../shared/names'
import { useNames } from '../../shared/names'
import type { Place, PlaceState, Scene, Scenes } from '../../../shared/visit'
import { backgroundFor, placeStatus } from './scene'

const HOME_SEEN = 'visit.homeSeen'

export function VisitScreen({ scenes, state, onEnter }: {
  scenes: Scenes
  state: MainState
  onEnter: (scene: Scene, sessionId: string, base: number) => void
}) {
  const api = window.companion.visit!
  const { character } = useNames()
  const [places, setPlaces] = useState<PlaceState[]>([])
  const [notice, setNotice] = useState('')
  /** 목록을 못 읽은 이유. 다음에 읽히면 지운다. */
  const [loadError, setLoadError] = useState('')
  const [entering, setEntering] = useState(false)

  const refresh = useCallback(async () => {
    const result = await api.request({ op: 'places' })
    if (result.ok) setPlaces(result.data.places)
    setLoadError(result.ok ? '' : result.error.userMessage)
  }, [api])
  useEffect(() => {
    void refresh()
    const timer = setInterval(() => void refresh(), 30_000)
    return () => clearInterval(timer)
  }, [refresh, primaryRoom(state).presence?.activity, primaryRoom(state).conversation.sessionEpoch])

  async function enter(scene: Scene) {
    if (entering) return
    setEntering(true)
    setNotice('')
    const base = primaryRoom(state).conversation.lastSeq
    const result = await api.request({ op: 'enter', place: scene.place })
    setEntering(false)
    if (!result.ok) {
      setNotice(result.error.userMessage)
      return void refresh()
    }
    if (scene.place === 'home') localStorage.setItem(HOME_SEEN, '1')
    onEnter(scene, result.data.sessionId, base)
  }

  const byPlace = new Map<Place, PlaceState>(places.map((item) => [item.place, item]))
  const home = byPlace.get('home')
  const invited = home && !home.locked && !localStorage.getItem(HOME_SEEN) && scenes.scenes.some((s) => s.place === 'home')

  return (
    <section className="visit" aria-label="놀러 가기">
      <p className="note">{josa(character, '이/가')} 있는 곳에 들러 보세요. 시간에 따라 모습이 달라요.</p>
      {invited && <div className="banner">{josa(character, '이/가')} 집에 초대해 줬어요</div>}
      {(notice || loadError) && <div className="banner warn" role="alert">{notice || loadError}</div>}
      <ul className="places">
        {scenes.scenes.map((scene) => {
          const info = byPlace.get(scene.place)
          const status = info ? placeStatus(info, character) : { text: `${josa(character, '을/를')} 부르는 중`, disabled: true }
          return (
            <li key={scene.place}>
              <button type="button" className="place" data-place={scene.place} disabled={status.disabled || entering}
                onClick={() => void enter(scene)}>
                <img src={backgroundFor(scene, info?.light ?? 'day')} alt="" />
                <strong>{scene.name}</strong>
                <span>{status.text}</span>
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
