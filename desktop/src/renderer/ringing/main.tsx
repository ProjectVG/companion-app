/** 전화 오는 창(screens.md 3절): 오른쪽 아래, 포커스를 뺏지 않는다. */
import { useEffect } from 'react'
import { mount } from '../shared/mount'
import { useMainState } from '../shared/useCompanion'
import { Avatar } from '../shared/ui/Avatar'
import { Key } from '../call/Key'
import { tone } from '../call/sound'
import { PRIMARY_CHARACTER, toneOf } from '../../shared/rooms'
import '../shared/fonts.css'
import '../shared/tokens.css'
import '../shared/ui/ui.css'
import '../call/key.css'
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
      <Avatar src={room?.face} name={name} tone={toneOf(room?.characterId ?? PRIMARY_CHARACTER)} size={48} />
      <div className="who">
        <h1>{name}</h1>
        <p>{state?.call.video ? '영상 통화가 왔어요' : '음성 통화가 왔어요'}</p>
      </div>
      <Key icon="phone" text="받기" kind="yes" onClick={() => void window.companion.call!.answer(true)} />
      <Key icon="phone-off" text="거절" kind="end" onClick={() => void window.companion.call!.answer(false)} />
    </main>
  )
}

document.documentElement.dataset.theme = 'dark' // 테마와 상관없이 어둡다.
mount(<Ringing />)
