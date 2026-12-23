/** 아바타 문서를 담는 틀. 뜨기 전이나 실패하면 보이지 않으므로 부르는 쪽이 정지 그림을 함께 둔다. */
import { useEffect, useRef, useState } from 'react'
import { fromAvatar, type AvatarModel, type ToAvatar } from '../../shared/avatar'
import { useNames } from '../shared/names'

/** 창 문서(app/index.html 등) 기준의 주소. */
const AVATAR_PAGE = '../avatar/avatar.html'

type State = Omit<Extract<ToAvatar, { type: 'state' }>, 'type'>
type Speech = Omit<Extract<ToAvatar, { type: 'speech' }>, 'type'>

export function AvatarFrame({ model, state, speech, onReady }: {
  model: AvatarModel
  state: State
  speech: Speech
  onReady: (ok: boolean) => void
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [ready, setReady] = useState(false)
  const { character } = useNames()
  const send = (message: ToAvatar) => frame.current?.contentWindow?.postMessage(message, '*')

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return
      const parsed = fromAvatar.safeParse(event.data)
      if (!parsed.success) return
      setReady(parsed.data.ok)
      onReady(parsed.data.ok)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [onReady])
  useEffect(() => {
    const element = frame.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry!.contentRect
      if (width > 0 && height > 0) send({ type: 'resize', width, height })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const { activity, mood, together, outfit } = state
  const props = state.props.join(',')
  useEffect(() => {
    if (ready) send({ type: 'state', activity, mood, together, outfit, props: props ? props.split(',') : [] })
  }, [ready, activity, mood, together, outfit, props])
  const { speaking, listening, thinking, level } = speech
  useEffect(() => {
    if (ready) send({ type: 'speech', speaking, listening, thinking, ...(level === undefined ? {} : { level }) })
  }, [ready, speaking, listening, thinking, level])

  return (
    <iframe ref={frame} className="avatar-frame" data-testid="avatar-frame" data-ready={ready} src={AVATAR_PAGE}
      title={character} tabIndex={-1} onLoad={() => send({ type: 'load', ...model })}
      style={{ border: 0, background: 'transparent', colorScheme: 'normal', width: '100%', height: '100%',
        visibility: ready ? 'visible' : 'hidden' }} />
  )
}
