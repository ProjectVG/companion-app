/** 날짜별 기록: 날짜별 메시지 수. 날짜를 누르면 방의 그 날짜로 간다. */
import { useState } from 'react'
import type { Room } from '../../../shared/rooms'
import { useLoaded } from './api'

export function HistoryTab({ room, onOpen }: { room: Room; onOpen: (date: string) => void }) {
  const [error, setError] = useState('')
  const { data } = useLoaded({ op: 'history.days', roomId: room.id }, room.conversation.sessionEpoch, setError)
  return (
    <section className="drawer" aria-label="기록">
      {error && <p className="banner error" role="alert">{error}</p>}
      {data?.length === 0 && <p className="note">아직 기록이 없어요.</p>}
      <ul className="list">
        {(data ?? []).map((day) => (
          <li key={day.date}>
            <button type="button" className="quiet day" onClick={() => onOpen(day.date)}>
              <time dateTime={day.date}>{day.date}</time>
              <span className="meta">메시지 {day.messages}개</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
