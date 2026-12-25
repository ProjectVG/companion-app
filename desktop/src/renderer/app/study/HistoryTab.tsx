/** 날짜별 기록: 달마다 묶은 날짜와 메시지 수. 날짜를 누르면 방의 그 날짜로 간다. */
import { useState } from 'react'
import type { StudyResults } from '../../../shared/ipc'
import type { Room } from '../../../shared/rooms'
import { Button } from '../../shared/ui/Button'
import { Icon } from '../../shared/ui/Icon'
import { Empty, Loading } from '../../shared/ui/Pane'
import { arrowFocus } from '../rooms/arrowFocus'
import { useLoaded } from './api'

type Day = StudyResults['history.days'][number]

const dayName = new Intl.DateTimeFormat('ko-KR', { month: 'long', day: 'numeric', weekday: 'long' })
const monthName = new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: 'long' })
/** 날짜만 있는 값은 그대로 읽으면 세계시 0시라, 이곳의 날짜로 읽는다. */
const local = (date: string) => new Date(`${date}T00:00:00`)

export function byMonth(days: readonly Day[]): { month: string; days: Day[] }[] {
  const groups: { month: string; days: Day[] }[] = []
  for (const day of days) {
    const month = monthName.format(local(day.date))
    const last = groups.at(-1)
    if (last?.month === month) last.days.push(day)
    else groups.push({ month, days: [day] })
  }
  return groups
}

export function HistoryTab({ room, onOpen }: { room: Room; onOpen: (date: string) => void }) {
  const [error, setError] = useState('')
  const { data, reload } = useLoaded({ op: 'history.days', roomId: room.id }, room.conversation.sessionEpoch, setError)
  if (!data) {
    if (error) {
      return <Empty title="대화 기록을 불러오지 못했어요" action={<Button onClick={() => { setError(''); void reload() }}>다시 시도</Button>}>{error}</Empty>
    }
    return room.conversation.connected ? <Loading /> : <Empty title="아직 연결되지 않았어요">연결되면 대화 기록이 표시돼요.</Empty>
  }
  if (data.length === 0) return <Empty title="대화 기록이 없어요">대화를 나누면 날짜별로 표시돼요.</Empty>
  return (
    <section className="column-body history" aria-label="대화 기록" onKeyDown={arrowFocus}>
      {byMonth(data).map((group) => (
        <div key={group.month} className="dated">
          <h2>{group.month}</h2>
          <ul>
            {group.days.map((day) => (
              <li key={day.date}>
                <button type="button" className="day-row" data-item onClick={() => onOpen(day.date)}>
                  <time dateTime={day.date}>{dayName.format(local(day.date))}</time>
                  <span>메시지 {day.messages}개</span>
                  <Icon name="chevron-right" size={16} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  )
}
