/**
 * 통화 탭(screens.md 3절, quality-bar M5): 통화 기록. 항목을 누르면 메시지의 그 통화 묶음으로 간다.
 * 기록이 없으면 다음 행동(통화 걸기)을 안내한다.
 */
import type { CallEntry } from '../../../shared/call'
import { PRIMARY_ROOM, toneOf, type Room } from '../../../shared/rooms'
import { Avatar } from '../../shared/ui/Avatar'
import { josa } from '../../../shared/names'
import { Icon } from '../../shared/ui/Icon'
import type { IconName } from '../../shared/ui/icons'

const time = new Intl.DateTimeFormat('ko-KR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const dayName = new Intl.DateTimeFormat('ko-KR', { month: 'long', day: 'numeric', weekday: 'long' })
const dayKey = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()

function dayLabel(at: string, now = new Date()): string {
  const days = Math.round((dayKey(now) - dayKey(new Date(at))) / 86_400_000)
  return days === 0 ? '오늘' : days === 1 ? '어제' : dayName.format(new Date(at))
}

export function length(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  return minutes > 0 ? `${minutes}분 ${seconds % 60}초` : `${seconds}초`
}

export function describe(call: CallEntry, character: string): string {
  if (call.status === 'missed') return '부재중 전화'
  if (call.status === 'declined') return '거절한 전화'
  const kind = call.video ? '영상 통화' : '음성 통화'
  const who = call.direction === 'in' ? `${josa(character, '이/가')} 걸었어요` : '내가 걸었어요'
  if (call.status === 'active') return `${kind} 중 · ${who}`
  return `${kind} · ${length(call.duration_s)} · ${who}`
}

function iconOf(call: CallEntry): IconName {
  if (call.status === 'missed') return 'phone-missed'
  if (call.status === 'declined') return 'phone-off'
  return call.direction === 'in' ? 'phone-incoming' : 'phone-outgoing'
}

export function CallsScreen({ calls, rooms, profile, video, problem, onOpen, onCallBack, onFriends }: {
  calls: CallEntry[]
  rooms: Record<string, Room>
  /** 첫 캐릭터의 팩 사진. */
  profile: string | null
  /** 영상 통화를 쓸 수 있다. 꺼져 있으면 지난 영상 통화도 음성으로 다시 건다. */
  video: boolean
  /** 걸 수 없는 이유(있으면 안내 문구). */
  problem: string
  onOpen: (call: CallEntry) => void
  onCallBack: (roomId: string, video: boolean) => void
  onFriends: () => void
}) {
  const nameOf = (call: CallEntry) => rooms[call.roomId]?.name ?? ''
  const face = (roomId: string) => (roomId === PRIMARY_ROOM ? profile : null)
  const groups: { label: string; calls: CallEntry[] }[] = []
  for (const call of calls) {
    const label = dayLabel(call.at)
    const last = groups.at(-1)
    if (last?.label === label) last.calls.push(call)
    else groups.push({ label, calls: [call] })
  }
  return (
    <section className="calls" aria-label="통화 기록">
      {problem && <p className="note problem" role="status">{problem}</p>}
      {calls.length === 0 ? (
        <div className="calls-empty" data-testid="calls-empty">
          <span className="ring"><Avatar src={profile} size={96} /><span className="badge-icon"><Icon name="phone" size={18} /></span></span>
          <h2>아직 통화한 적이 없어요</h2>
          <p>친구에게 전화를 걸면 목소리로 이야기할 수 있어요.<br />통화 기록은 여기에 쌓여요.</p>
          <div className="actions">
            <button type="button" className="primary" onClick={onFriends}><Icon name="phone" size={16} />친구 고르기</button>
          </div>
        </div>
      ) : groups.map((group) => (
        <div key={group.label} className="call-group">
          <h2>{group.label}</h2>
          <ul>
            {group.calls.map((call) => (
              <li key={`${call.roomId}:${call.session_id}`} data-status={call.status} data-testid="call-entry">
                <button type="button" className="entry" onClick={() => onOpen(call)}>
                  <Avatar src={face(call.roomId)} name={nameOf(call)} tone={toneOf(rooms[call.roomId]?.characterId ?? '')} size={44} />
                  <span className="text">
                    <strong>{nameOf(call)}</strong>
                    <span className="sub"><Icon name={iconOf(call)} size={14} />{describe(call, nameOf(call))}</span>
                  </span>
                  <time dateTime={call.at}>{time.format(new Date(call.at))}</time>
                </button>
                <button type="button" className="redial" aria-label={`${nameOf(call)}에게 ${video && call.video ? '영상 통화' : '음성 통화'} 다시 걸기`}
                  title="다시 걸기" onClick={() => onCallBack(call.roomId, video && call.video)}>
                  <Icon name={video && call.video ? 'video' : 'phone'} size={18} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  )
}
