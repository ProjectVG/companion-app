/** 방: 머리글(사진·이름·지금 하는 일, 전화, ⋯)과 대화. 방마다 하나씩 띄워 두고 보이는 방만 머리글을 그린다. */
import { useState } from 'react'
import type { MainState } from '../../../shared/ipc'
import { PRIMARY_ROOM, toneOf, type Room } from '../../../shared/rooms'
import { NamesContext } from '../../shared/names'
import { Avatar } from '../../shared/ui/Avatar'
import { IconButton } from '../../shared/ui/Button'
import { below, Menu, type MenuAt } from '../../shared/ui/Menu'
import { CallButtons, DialProblem, type Dial } from '../CallButtons'
import { ChatScreen } from '../chat/ChatScreen'
import { presenceText } from '../profile'
import type { SettingsPage } from '../study/SettingsScreen'
import { Broken } from './Broken'
import { prefItems } from './ChatList'
import { EndDialog } from './EndDialog'

export type Jump = { date: string } | { seq: number; at: string }

export function RoomView({ state, room, active, face, jump, dial, onBack, onProfile, onHistory, onMemory, onSettings, onRemoved }: {
  state: MainState
  room: Room
  active: boolean
  face: string | null
  jump: Jump | null
  dial: Dial
  onBack: () => void
  onProfile: () => void
  onHistory: () => void
  onMemory: (seq: number) => void
  onSettings: (page: SettingsPage) => void
  onRemoved: () => void
}) {
  const [menu, setMenu] = useState<MenuAt | null>(null)
  const [find, setFind] = useState(0)
  const [removing, setRemoving] = useState(false)
  const [error, setError] = useState('')
  const profile = room.id === PRIMARY_ROOM ? face : null
  return (
    <NamesContext value={{ character: room.name, app: state.app.appName, tone: toneOf(room.characterId) }}>
      {active && (
        <header className="pane-head room-head">
          <div>
            <IconButton icon="chevron-left" label="목록으로" className="narrow-only" onClick={onBack} />
            <div className="who">
              <button type="button" className="to-profile" aria-label={`${room.name} 프로필`} title="프로필" onClick={onProfile}>
                <Avatar src={profile} size={36} />
              </button>
              <div>
                <h1>{room.name}</h1>
                <p className="presence" data-testid="presence">{presenceText(room.presence)}</p>
              </div>
            </div>
            {room.ok && <CallButtons dial={dial} state={state} roomId={room.id} />}
            <IconButton icon="ellipsis" label="채팅방 메뉴" aria-haspopup="menu" aria-expanded={!!menu}
              onClick={(event) => setMenu(below(event.currentTarget))} />
            {menu && <Menu at={menu} onClose={() => setMenu(null)} items={[
              { label: '검색', icon: 'search', onSelect: () => setFind(find + 1) },
              { label: '대화 기록', icon: 'calendar', onSelect: onHistory },
              null,
              ...prefItems(room),
              null,
              { label: '프로필', icon: 'user', onSelect: onProfile },
            ]} />}
          </div>
        </header>
      )}
      {active && <DialProblem dial={dial} state={state} roomId={room.id} onSettings={onSettings} />}
      {room.ok
        ? <ChatScreen state={state} room={room} active={active} find={find} profile={profile} jump={jump}
            onCallBack={() => dial.call(room.id, false)} onMemory={onMemory} onSettings={() => onSettings('ai')} />
        : <Broken room={room} error={error} onRemove={() => { setError(''); setRemoving(true) }} />}
      {removing && <EndDialog room={room} kind="remove" onClose={() => setRemoving(false)} onDone={onRemoved} onError={setError} />}
    </NamesContext>
  )
}
