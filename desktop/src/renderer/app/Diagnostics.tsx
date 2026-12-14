/** R0 진단 화면. R1에서 메시지 화면으로 바꾼다. */
import { useEffect, useState, type FormEvent } from 'react'
import type { EngineEvent } from '../../shared/engine-types'
import { useMainState } from '../shared/useCompanion'
import { ModelsPanel } from './ModelsPanel'

export function Diagnostics() {
  const state = useMainState()
  const [events, setEvents] = useState<EngineEvent[]>([])
  const [text, setText] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    const conv = window.companion.conv!
    const merge = (fresh: EngineEvent[]) => setEvents((previous) => {
      const bySeq = new Map([...previous, ...fresh].map((event) => [event.seq, event]))
      return [...bySeq.values()].sort((a, b) => a.seq - b.seq).slice(-8)
    })
    const off = conv.onEvents(merge)
    void conv.page(8).then((result) => result.ok && merge(result.data.events))
    return off
  }, [])

  // 초기화(reset)되면 화면 사본도 비운다.
  const emptied = state !== null && state.conversation.lastSeq === 0
  useEffect(() => {
    if (emptied) setEvents([])
  }, [emptied])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!text.trim()) return
    const result = await window.companion.conv!.send(text)
    if (result.ok) setText('')
    setError(result.ok ? '' : result.error.userMessage)
  }

  if (!state) return <main>불러오는 중…</main>
  return (
    <main>
      <h1>진단</h1>
      <table>
        <tbody>
          <tr><th>엔진</th><td data-testid="phase">{state.engine.phase}</td></tr>
          <tr><th>세부</th><td>{state.engine.detail ?? '-'}</td></tr>
          <tr><th>기억 준비</th><td>{state.engine.memoryReady ? '예' : '아니오'}</td></tr>
          <tr><th>세션</th><td>{state.engine.sessionEpoch?.slice(0, 8) ?? '-'}</td></tr>
          <tr><th>연결</th><td data-testid="connected">{state.conversation.connected ? '연결됨' : '끊김'}</td></tr>
          <tr><th>마지막 seq</th><td>{state.conversation.lastSeq}</td></tr>
        </tbody>
      </table>
      <ModelsPanel models={state.models} />
      <h2>마지막 이벤트</h2>
      <table>
        <tbody data-testid="events">
          {events.map((event) => (
            <tr key={event.seq}><td>{event.seq}</td><td>{event.type}</td><td>{event.text ?? event.code ?? ''}</td></tr>
          ))}
        </tbody>
      </table>
      <form onSubmit={submit}>
        <input value={text} onChange={(event) => setText(event.target.value)} aria-label="메시지" placeholder="모의 응답 시험" />
        <button type="submit">보내기</button>
      </form>
      {error && <p role="alert">{error}</p>}
    </main>
  )
}
