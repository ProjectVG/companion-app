/** 기록: 날짜별 메시지 수. 날짜를 누르면 메시지 화면의 그 날짜로 간다. */
import { useLoaded } from './api'

export function HistoryTab({ epoch, onOpen, onError }: {
  epoch: string | null
  onOpen: (date: string) => void
  onError: (message: string) => void
}) {
  const { data } = useLoaded({ op: 'history.days' }, epoch, onError)
  return (
    <section aria-label="기록">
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
