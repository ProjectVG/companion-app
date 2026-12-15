/** 통화 탭(screens.md 3절): 통화 목록. 항목을 누르면 메시지의 그 통화 묶음으로 간다. */
import type { CallEntry } from '../../../shared/call'

const when = new Intl.DateTimeFormat('ko-KR', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' })

export function describe(call: CallEntry): string {
  if (call.status === 'missed') return '부재중 전화'
  if (call.status === 'declined') return '거절한 전화'
  const kind = call.video ? '영상 통화' : '음성 통화'
  const who = call.direction === 'in' ? '서하가 걸었어요' : '내가 걸었어요'
  if (call.status === 'active') return `${kind} 중 · ${who}`
  return `${kind} · ${Math.floor(call.duration_s / 60)}분 ${call.duration_s % 60}초 · ${who}`
}

export function CallsScreen({ calls, onOpen, onCallBack }: {
  calls: CallEntry[]
  onOpen: (call: CallEntry) => void
  onCallBack: (video: boolean) => void
}) {
  return (
    <section className="calls" aria-label="통화 기록">
      {calls.length === 0 && <p className="note">아직 통화한 적이 없어요.</p>}
      <ul>
        {calls.map((call) => (
          <li key={call.session_id} data-status={call.status} data-testid="call-entry">
            <button type="button" className="quiet entry" onClick={() => onOpen(call)}>
              <strong>{when.format(new Date(call.at))}</strong>
              <span>{describe(call)}</span>
            </button>
            <button type="button" className="quiet" onClick={() => onCallBack(call.video)}>다시 걸기</button>
          </li>
        ))}
      </ul>
    </section>
  )
}
