/** 채팅 목록: 마지막 말, 시각, 안 읽은 수, 입력 중, 보내지 못함, 고정, 방별 알림 끄기. */
import { useRef, useState } from 'react'
import { PRIMARY_ROOM, toneOf, type Room } from '../../../shared/rooms'
import { Avatar } from '../../shared/ui/Avatar'
import { Icon } from '../../shared/ui/Icon'
import { arrowFocus } from './arrowFocus'
import { chatRooms, keepOrder, listTime } from './order'

export function ChatList({ rooms, current, face, onOpen }: {
  rooms: Record<string, Room>
  /** 지금 보고 있는 방. */
  current: string
  /** 첫 캐릭터의 팩 사진. */
  face: string | null
  onOpen: (roomId: string) => void
}) {
  const [hovering, setHovering] = useState(false)
  const [menu, setMenu] = useState<{ room: Room; x: number; y: number } | null>(null)
  const shown = useRef<string[]>([])
  const sorted = chatRooms(rooms)
  // 누르려던 방이 새 말 때문에 옮겨 가지 않게 마우스가 올라 있는 동안은 차례를 바꾸지 않는다.
  const list = hovering ? keepOrder(shown.current, sorted) : sorted
  shown.current = list.map((room) => room.id)
  const prefs = (room: Room, change: { pinned?: boolean; muted?: boolean }) => {
    setMenu(null)
    void window.companion.rooms!.request({ op: 'prefs', roomId: room.id, ...change })
  }
  return (
    <>
      {list.length === 0 && <p className="note pane-empty">아직 나눈 대화가 없어요. 친구에게 말을 걸어 보세요.</p>}
      <ul className="roomlist" aria-label="채팅 목록" onKeyDown={arrowFocus}
        onMouseEnter={() => setHovering(true)} onMouseLeave={() => setHovering(false)}>
        {list.map((room) => {
          const { typing, unread } = room.conversation
          const preview = typing ? '입력 중…' : room.sendFailed ? '보내지 못했어요' : room.last?.text ?? ''
          return (
            <li key={room.id}>
              <button type="button" className="roomrow" data-item data-room={room.id}
                aria-current={room.id === current ? 'true' : undefined}
                aria-label={[room.name, preview, unread > 0 ? `안 읽은 말 ${unread}개` : '', room.pinned ? '고정' : '',
                  room.muted ? '알림 끔' : ''].filter(Boolean).join(', ')}
                onClick={() => onOpen(room.id)}
                onContextMenu={(event) => {
                  event.preventDefault()
                  const box = event.currentTarget.getBoundingClientRect()
                  setMenu({ room, x: event.clientX || box.left + 40, y: event.clientY || box.bottom })
                }}>
                <Avatar src={room.id === PRIMARY_ROOM ? face : null} name={room.name} tone={toneOf(room.characterId)} size={44} />
                <span className="text">
                  <span className="top">
                    <strong>{room.name}</strong>
                    {room.pinned && <Icon name="pin" size={12} />}
                    {room.muted && <Icon name="bell-off" size={12} />}
                    {room.last && <time dateTime={room.last.at}>{listTime(room.last.at)}</time>}
                  </span>
                  <span className="bottom">
                    <span className={`preview${typing ? ' typing' : ''}${room.sendFailed && !typing ? ' bad' : ''}`}>{preview}</span>
                    {unread > 0 && <span className="count">{unread > 99 ? '99+' : unread}</span>}
                  </span>
                </span>
              </button>
            </li>
          )
        })}
      </ul>
      {menu && (
        <>
          <div className="menu-backdrop" onClick={() => setMenu(null)} />
          <div className="menu" role="menu" style={{ left: menu.x, top: menu.y }}
            onKeyDown={(event) => { if (event.key === 'Escape') setMenu(null) }}>
            <button type="button" role="menuitem" className="quiet" autoFocus
              onClick={() => prefs(menu.room, { pinned: !menu.room.pinned })}>{menu.room.pinned ? '고정 풀기' : '고정'}</button>
            <button type="button" role="menuitem" className="quiet"
              onClick={() => prefs(menu.room, { muted: !menu.room.muted })}>{menu.room.muted ? '알림 켜기' : '알림 끄기'}</button>
          </div>
        </>
      )}
    </>
  )
}
