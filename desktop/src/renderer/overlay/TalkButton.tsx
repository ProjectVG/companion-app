/** 누르고 말하기(DESK-08): 누르는 동안 듣고, 떼면 받아 적은 말을 보낸다. */
import { useEffect, useRef, useState } from 'react'
import { HEARD_ERROR_TEXT, type Heard } from '../../shared/call'
import { openMic } from '../call/sound'
import { Uplink } from '../call/uplink'

export function TalkButton({ show, micId, onStart, onText, onError }: {
  /** 마우스가 가까이 있다. 아니면 숨는다(키보드 초점이 오면 그대로 보인다). */
  show: boolean
  micId: string
  /** 누르기 시작했다. 서하가 말하는 중이면 멈춘다. */
  onStart: () => void
  onText: (text: string) => void
  onError: (message: string) => void
}) {
  const [holding, setHolding] = useState(false)
  const held = useRef(false)
  const close = useRef<(() => void) | null>(null)
  const callbacks = useRef({ onText, onError })
  callbacks.current = { onText, onError }

  const uplink = useRef<Uplink | null>(null)
  uplink.current ??= new Uplink(
    async (pcm, flags) => {
      const result = await window.companion.voice!.dictate(pcm, flags.end)
      if (!result.ok) {
        callbacks.current.onError(result.error.userMessage)
        throw new Error('listen_failed')
      }
      return result.data
    },
    () => ({ speaking: false, headphones: true, ptt: true }),
    (event: Heard) => {
      if (event.type !== 'final') return
      if (event.text) callbacks.current.onText(event.text)
      else if (event.error) callbacks.current.onError(HEARD_ERROR_TEXT[event.error])
    },
  )

  const start = () => {
    if (held.current) return
    held.current = true
    setHolding(true)
    onStart()
    void openMic(micId, (pcm) => { if (held.current) uplink.current!.push(pcm) }).then((stop) => {
      // 마이크가 열리기 전에 손을 뗐다.
      if (!held.current) return stop()
      close.current = stop
    }, () => callbacks.current.onError('마이크를 열 수 없어요.'))
  }
  const stop = () => {
    if (!held.current) return
    held.current = false
    setHolding(false)
    close.current?.()
    close.current = null
    uplink.current!.end()
  }
  useEffect(() => () => { close.current?.() }, [])

  return (
    <button type="button" className="talk" data-hit data-testid="overlay-talk" aria-pressed={holding} data-show={show || undefined}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        start()
      }}
      onPointerUp={stop} onPointerCancel={stop} onLostPointerCapture={stop}>
      {holding ? '듣는 중…' : '누르고 말하기'}
    </button>
  )
}
