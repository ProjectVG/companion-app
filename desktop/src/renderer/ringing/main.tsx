/** 전화 오는 창(screens.md 3절): 오른쪽 아래, 포커스를 뺏지 않는다. */
import { useEffect } from 'react'
import { mount } from '../shared/mount'
import { useMainState } from '../shared/useCompanion'
import { tone } from '../call/sound'
import { PRIMARY_CHARACTER, toneOf } from '../../shared/rooms'
import '../shared/fonts.css'
import './ringing.css'

function Ringing() {
  const state = useMainState()
  const ring = !!state && state.call.phase === 'ringing' && state.call.prefs.ringSound
  const room = state?.rooms[state.call.roomId]
  const name = room?.name ?? ''
  useEffect(() => { if (name) document.title = name }, [name])
  useEffect(() => (ring ? tone([660, 880], 2.5, 0.06) : undefined), [ring])
  return (
    <main className="ringing">
      <span className="face" data-tone={toneOf(room?.characterId ?? PRIMARY_CHARACTER)} aria-hidden="true">{Array.from(name)[0]}</span>
      <h1>{name} · {state?.call.video ? '영상 통화' : '음성 통화'}</h1>
      <div>
        <button type="button" className="accept" onClick={() => void window.companion.call!.answer(true)}>받기</button>
        <button type="button" onClick={() => void window.companion.call!.answer(false)}>거절</button>
      </div>
    </main>
  )
}

mount(<Ringing />)
