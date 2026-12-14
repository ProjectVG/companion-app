/**
 * 방금 도착한 서하의 말은 한꺼번에 띄우지 않고 메시지마다 "쓰는 중 → 말풍선"을 되풀이한다.
 * 처음 불러온 지난 말은 바로 보인다.
 */
import { useEffect, useRef, useState } from 'react'
import { typingDelay, type ChatMessage } from './timeline'

export function useReveal(messages: ChatMessage[], loaded: boolean, liveAfter: number) {
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set())
  const seen = useRef(new Set<string>())

  // 화면을 연 뒤에 온 서하의 말만 늦춰 보인다.
  const pending = loaded
    ? messages.filter((message) => message.from === 'seoha' && message.seq > liveAfter && !shown.has(message.key))
    : []
  const next = pending[0]

  useEffect(() => {
    if (!next) return
    const timer = setTimeout(() => {
      seen.current.add(next.key)
      setShown(new Set(seen.current))
    }, typingDelay(next.text))
    return () => clearTimeout(timer)
  }, [next?.key]) // eslint-disable-line react-hooks/exhaustive-deps -- 다음 메시지가 바뀔 때만 다시 잰다.

  const hidden = new Set(pending.map((message) => message.key))
  return { visible: messages.filter((message) => !hidden.has(message.key)), revealing: pending.length > 0 }
}
