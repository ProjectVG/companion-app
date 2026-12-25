/** 채팅 목록의 차례와 시각 표시(characters.md 1절). 화면과 시험이 함께 쓴다. */
import type { Room } from '../../../shared/rooms'

/** 채팅에 나오는 방: 말이 오간 방. 말이 한 번도 없던 캐릭터는 친구 목록에만 있다. 고정이 먼저, 그다음 최근 순. */
export function chatRooms(rooms: Record<string, Room>): Room[] {
  return Object.values(rooms)
    .filter((room) => room.last || room.conversation.typing || room.conversation.unread > 0 || room.sendFailed)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || time(b) - time(a) || a.name.localeCompare(b.name, 'ko'))
}

const time = (room: Room) => (room.last ? Date.parse(room.last.at) : 0)

/** 마우스가 목록 위에 있는 동안: 보이던 차례를 지키고 새 방만 뒤에 붙인다. */
export function keepOrder(shown: readonly string[], rooms: Room[]): Room[] {
  const byId = new Map(rooms.map((room) => [room.id, room]))
  const kept = shown.flatMap((id) => (byId.get(id) ? [byId.get(id)!] : []))
  return [...kept, ...rooms.filter((room) => !shown.includes(room.id))]
}

const clock = new Intl.DateTimeFormat('ko-KR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const date = new Intl.DateTimeFormat('ko-KR', { month: 'long', day: 'numeric' })
const dayStart = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime()

/** 오늘은 시각, 어제는 "어제", 그 전은 날짜. */
export function listTime(at: string, now = new Date()): string {
  const days = Math.round((dayStart(now) - dayStart(new Date(at))) / 86_400_000)
  return days <= 0 ? clock.format(new Date(at)) : days === 1 ? '어제' : date.format(new Date(at))
}
