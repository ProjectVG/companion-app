/**
 * 통화 탭(screens.md 3절, quality-bar M5): 통화 기록. 항목을 누르면 메시지의 그 통화 묶음으로 간다.
 * 기록이 없으면 다음 행동(통화 걸기)을 안내한다.
 */
import type { CallEntry } from '../../../shared/call'
import { PRIMARY_ROOM, toneOf, type Room } from '../../../shared/rooms'
import { Avatar } from '../../shared/ui/Avatar'
import { josa } from '../../../shared/names'
import { Button, IconButton } from '../../shared/ui/Button'
import { ListItem } from '../../shared/ui/ListItem'
import { Empty, Loading, Strip } from '../../shared/ui/Pane'
import type { CallHistory } from './useCalls'
import { arrowFocus } from '../rooms/arrowFocus'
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

export function CallsScreen({ history, waiting, rooms, profile, video, onOpen, onCallBack, onFriends }: {
  history: CallHistory
  /** 엔진과 이어지기를 기다리는 중이다. 이어질 수 없으면 false. */
  waiting: boolean
  rooms: Record<string, Room>
  /** 첫 캐릭터의 팩 사진. */
  profile: string | null
  /** 영상 통화를 쓸 수 있다. 꺼져 있으면 지난 영상 통화도 음성으로 다시 건다. */
  video: boolean
  onOpen: (call: CallEntry) => void
  onCallBack: (roomId: string, video: boolean) => void
  onFriends: () => void
}) {
  const { unread, error, refresh } = history
  // 친구가 하나도 없으면 읽을 기록도 없다.
  const calls = history.calls ?? (Object.keys(rooms).length === 0 ? [] : null)
  const nameOf = (call: CallEntry) => rooms[call.roomId]?.name ?? ''
  const face = (roomId: string) => (roomId === PRIMARY_ROOM ? profile : null)
  const retry = <Button onClick={refresh}>다시 시도</Button>
  if (!calls) {
    if (!error && waiting) return <Loading />
    return <Empty title="통화 기록을 불러오지 못했어요" testId="calls-failed" action={retry}>{error || '친구들과 연결되지 않았어요.'}</Empty>
  }
  const missing = unread.flatMap((roomId) => rooms[roomId]?.name ?? [])
  const groups: { label: string; calls: CallEntry[] }[] = []
  for (const call of calls) {
    const label = dayLabel(call.at)
    const last = groups.at(-1)
    if (last?.label === label) last.calls.push(call)
    else groups.push({ label, calls: [call] })
  }
  return (
    <>
      {(error || missing.length > 0) && (
        <Strip tone="warn" testId="calls-partial" actions={retry}>
          {error ? `새 기록을 불러오지 못했어요. ${error}` : `${missing.join(', ')}의 통화 기록은 불러오지 못했어요.`}
        </Strip>
      )}
      {calls.length === 0 ? (missing.length === 0 && (
        <Empty title="아직 통화한 적이 없어요" testId="calls-empty"
          action={<Button kind="primary" large icon="phone" onClick={onFriends}>친구 고르기</Button>}>
          친구에게 전화를 걸면 목소리로 이야기할 수 있어요. 통화 기록은 여기에 쌓여요.
        </Empty>
      )) : (
        <div className="scroll">
          <section className="column-body calls" aria-label="통화 기록" onKeyDown={arrowFocus}>
            {groups.map((group) => (
              <div key={group.label} className="dated">
                <h2>{group.label}</h2>
                <ul>
                  {group.calls.map((call) => (
                    <li key={`${call.roomId}:${call.session_id}`} data-status={call.status} data-testid="call-entry">
                      <ListItem onClick={() => onOpen(call)} title={nameOf(call)}
                        media={<Avatar src={face(call.roomId)} name={nameOf(call)} tone={toneOf(rooms[call.roomId]?.characterId ?? '')} size={44} />}
                        sub={<><Icon name={iconOf(call)} size={14} />{describe(call, nameOf(call))}</>} subTone={call.status === 'missed' ? 'bad' : undefined}
                        time={<time dateTime={call.at}>{time.format(new Date(call.at))}</time>} />
                      <IconButton icon={video && call.video ? 'video' : 'phone'} label="다시 걸기"
                        aria-label={`${nameOf(call)}에게 ${video && call.video ? '영상 통화' : '음성 통화'} 다시 걸기`}
                        onClick={() => onCallBack(call.roomId, video && call.video)} />
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </section>
        </div>
      )}
    </>
  )
}
