/** 채팅 목록: 마지막 말, 시각, 안 읽은 수, 입력 중, 보내지 못함, 고정, 방별 알림 끄기. */
import { useRef, useState } from 'react'
import { PRIMARY_ROOM, toneOf, type Room } from '../../../shared/rooms'
import { Avatar } from '../../shared/ui/Avatar'
import { Icon } from '../../shared/ui/Icon'
import { ListItem } from '../../shared/ui/ListItem'
import { atPointer, Menu, type MenuAt, type MenuItem } from '../../shared/ui/Menu'
import { Empty } from '../../shared/ui/Pane'
import { arrowFocus } from './arrowFocus'
import { chatRooms, keepOrder, listTime } from './order'

/** 고정과 알림. 채팅 목록의 오른쪽 클릭 메뉴와 방 메뉴가 함께 쓴다. */
export function prefItems(room: Room): MenuItem[] {
  const prefs = (change: { pinned?: boolean; muted?: boolean }) =>
    void window.companion.rooms!.request({ op: 'prefs', roomId: room.id, ...change })
  return [
    { label: room.muted ? '알림 켜기' : '알림 끄기', icon: room.muted ? 'bell' : 'bell-off', onSelect: () => prefs({ muted: !room.muted }) },
    { label: room.pinned ? '상단 고정 해제' : '상단 고정', icon: room.pinned ? 'pin-off' : 'pin', onSelect: () => prefs({ pinned: !room.pinned }) },
  ]
}

export function ChatList({ rooms, current, face, onOpen }: {
  rooms: Record<string, Room>
  /** 지금 보고 있는 방. */
  current: string
  /** 첫 캐릭터의 팩 사진. */
  face: string | null
  onOpen: (roomId: string) => void
}) {
  const [hovering, setHovering] = useState(false)
  const [menu, setMenu] = useState<{ room: Room; at: MenuAt } | null>(null)
  const shown = useRef<string[]>([])
  const sorted = chatRooms(rooms)
  // 누르려던 방이 새 말 때문에 옮겨 가지 않게 마우스가 올라 있는 동안은 차례를 바꾸지 않는다.
  const list = hovering ? keepOrder(shown.current, sorted) : sorted
  shown.current = list.map((room) => room.id)
  if (list.length === 0) return <Empty title="대화가 없어요">친구에게 메시지를 보내 보세요.</Empty>
  return (
    <>
      <ul className="items" aria-label="채팅 목록" onKeyDown={arrowFocus}
        onMouseEnter={() => setHovering(true)} onMouseLeave={() => setHovering(false)}>
        {list.map((room) => {
          const { typing, unread } = room.conversation
          const preview = typing ? '입력 중…' : room.sendFailed ? '전송 실패' : room.last?.text ?? ''
          return (
            <li key={room.id}>
              <ListItem data-room={room.id} current={room.id === current}
                media={<Avatar src={room.id === PRIMARY_ROOM ? face : null} name={room.name} tone={toneOf(room.characterId)} size={44} />}
                title={room.name} sub={preview} subTone={typing ? 'accent' : room.sendFailed ? 'bad' : undefined}
                marks={<>{room.pinned && <Icon name="pin" size={14} />}{room.muted && <Icon name="bell-off" size={14} />}</>}
                time={room.last && <time dateTime={room.last.at}>{listTime(room.last.at)}</time>}
                badge={unread > 0 ? (unread > 99 ? '99+' : String(unread)) : undefined}
                aria-label={[room.name, preview, unread > 0 ? `안 읽은 메시지 ${unread}개` : '', room.pinned ? '상단 고정' : '',
                  room.muted ? '알림 끔' : ''].filter(Boolean).join(', ')}
                onClick={() => onOpen(room.id)}
                onContextMenu={(event) => {
                  event.preventDefault()
                  event.currentTarget.focus()
                  setMenu({ room, at: atPointer(event) })
                }} />
            </li>
          )
        })}
      </ul>
      {menu && <Menu at={menu.at} items={prefItems(menu.room)} onClose={() => setMenu(null)} />}
    </>
  )
}
