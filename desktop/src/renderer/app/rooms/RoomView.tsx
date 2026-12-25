/** 방: 머리글(사진·이름·지금 하는 일, 전화, ⋯)과 대화. 방마다 하나씩 띄워 두고 보이는 방만 머리글을 그린다. */
import { useState } from 'react'
import type { MainState } from '../../../shared/ipc'
import { PRIMARY_ROOM, toneOf, type Room } from '../../../shared/rooms'
import { NamesContext } from '../../shared/names'
import { Avatar } from '../../shared/ui/Avatar'
import { Icon } from '../../shared/ui/Icon'
import { CallButtons, type Dial } from '../CallButtons'
import { ChatScreen } from '../chat/ChatScreen'
import { presenceText } from '../profile'
import { Broken } from './Broken'
import { EndDialog } from './EndDialog'

export type Jump = { date: string } | { seq: number; at: string }

export function RoomView({ state, room, active, face, jump, dial, onBack, onProfile, onHistory, onMemory, onSettings, onVoiceSettings, onRemoved }: {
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
  onSettings: () => void
  onVoiceSettings: () => void
  onRemoved: () => void
}) {
  const [menu, setMenu] = useState(false)
  const [find, setFind] = useState(0)
  const [removing, setRemoving] = useState(false)
  const profile = room.id === PRIMARY_ROOM ? face : null
  const prefs = (change: { pinned?: boolean; muted?: boolean }) =>
    void window.companion.rooms!.request({ op: 'prefs', roomId: room.id, ...change })
  const pick = (run: () => void) => () => { setMenu(false); run() }
  return (
    <NamesContext value={{ character: room.name, app: state.app.appName, tone: toneOf(room.characterId) }}>
      {active && (
        <header>
          <button type="button" className="quiet iconbtn back" aria-label="목록으로" onClick={onBack}>
            <Icon name="chevron-left" size={22} />
          </button>
          <div className="who">
            <button type="button" className="quiet to-profile" aria-label={`${room.name} 프로필`} onClick={onProfile}>
              <Avatar src={profile} size={36} />
            </button>
            <div>
              <h1>{room.name}</h1>
              <p className="presence" data-testid="presence">{presenceText(room.presence)}</p>
            </div>
          </div>
          {room.ok && <CallButtons dial={dial} state={state} roomId={room.id} onSettings={onVoiceSettings} />}
          <div className="more">
            <button type="button" className="quiet iconbtn" aria-label="방 메뉴" aria-haspopup="menu" aria-expanded={menu}
              onClick={() => setMenu(!menu)}><Icon name="ellipsis" size={20} /></button>
            {menu && (
              <>
                <div className="menu-backdrop" onClick={() => setMenu(false)} />
                <div className="menu below" role="menu" onKeyDown={(event) => { if (event.key === 'Escape') setMenu(false) }}>
                  <button type="button" role="menuitem" className="quiet" autoFocus onClick={pick(() => setFind(find + 1))}>찾기</button>
                  <button type="button" role="menuitem" className="quiet" onClick={pick(onHistory)}>날짜별 기록</button>
                  <button type="button" role="menuitem" className="quiet" onClick={pick(() => prefs({ muted: !room.muted }))}>
                    {room.muted ? '알림 켜기' : '알림 끄기'}</button>
                  <button type="button" role="menuitem" className="quiet" onClick={pick(() => prefs({ pinned: !room.pinned }))}>
                    {room.pinned ? '고정 풀기' : '고정'}</button>
                  <button type="button" role="menuitem" className="quiet" onClick={pick(onProfile)}>프로필</button>
                </div>
              </>
            )}
          </div>
        </header>
      )}
      {room.ok
        ? <ChatScreen state={state} room={room} active={active} find={find} profile={profile} jump={jump}
            onCallBack={() => dial.call(room.id, false)} onMemory={onMemory} onSettings={onSettings} />
        : <Broken room={room} onRemove={() => setRemoving(true)} />}
      {removing && <EndDialog room={room} kind="remove" onClose={() => setRemoving(false)} onDone={onRemoved} onError={() => {}} />}
    </NamesContext>
  )
}
