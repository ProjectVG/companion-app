/** 전화 오는 창(screens.md 3절): 오른쪽 아래, 포커스를 뺏지 않는다. */
import { useEffect } from 'react'
import { mount } from '../shared/mount'
import { useMainState } from '../shared/useCompanion'
import { tone } from '../call/sound'
import './ringing.css'

function Ringing() {
  const state = useMainState()
  const ring = !!state && state.call.phase === 'ringing' && state.call.prefs.ringSound
  useEffect(() => (ring ? tone([660, 880], 2.5, 0.06) : undefined), [ring])
  return (
    <main className="ringing">
      <span className="face" aria-hidden="true">서</span>
      <h1>서하 · {state?.call.video ? '영상 통화' : '음성 통화'}</h1>
      <div>
        <button type="button" className="accept" onClick={() => void window.companion.call!.answer(true)}>받기</button>
        <button type="button" onClick={() => void window.companion.call!.answer(false)}>거절</button>
      </div>
    </main>
  )
}

mount(<Ringing />)
