/** 친구: 맨 위 내 이름(화면에만 쓴다), 캐릭터 목록, 준비된 캐릭터 추가. */
import { useEffect, useState } from 'react'
import { MY_NAME_MAX, PRIMARY_ROOM, toneOf, type Room, type Template } from '../../../shared/rooms'
import { statusText } from '../profile'
import { Avatar } from '../../shared/ui/Avatar'
import { arrowFocus } from './arrowFocus'

export function FriendList({ rooms, current, face, ready, onOpen, onAdded }: {
  rooms: Record<string, Room>
  current: string
  face: string | null
  /** 엔진이 준비됐다. */
  ready: boolean
  onOpen: (roomId: string) => void
  onAdded: (roomId: string) => void
}) {
  const api = window.companion.rooms!
  const [me, setMe] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const [templates, setTemplates] = useState<Template[]>([])
  const [adding, setAdding] = useState('')
  const [error, setError] = useState('')
  const list = Object.values(rooms)
  const count = list.length

  useEffect(() => {
    if (!ready) return
    void api.request({ op: 'me' }).then((result) => result.ok && setMe(result.data.name))
  }, [api, ready])
  useEffect(() => {
    if (!ready) return
    void api.request({ op: 'templates' }).then((result) => result.ok && setTemplates(result.data))
  }, [api, ready, count])

  async function saveMe() {
    const name = (editing ?? '').trim()
    setEditing(null)
    if (name === me) return
    const result = await api.request({ op: 'setMe', name })
    if (result.ok) setMe(result.data.name)
    setError(result.ok ? '' : result.error.userMessage)
  }

  async function add(template: string) {
    setAdding(template)
    const result = await api.request({ op: 'add', template })
    setAdding('')
    setError(result.ok ? '' : result.error.userMessage)
    if (result.ok) onAdded(result.data.roomId)
  }

  const addable = templates.filter((template) => !template.added)
  return (
    <div className="friends">
      <div className="me">
        <Avatar name={me || '나'} tone={0} size={44} />
        {editing === null ? (
          <button type="button" className="quiet" disabled={!ready} title="이 화면에만 보이는 이름" onClick={() => setEditing(me)}>
            {me || '내 이름 정하기'}
          </button>
        ) : (
          <input autoFocus value={editing} maxLength={MY_NAME_MAX} aria-label="내 이름"
            onChange={(event) => setEditing(event.target.value)} onBlur={() => void saveMe()}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur()
              if (event.key === 'Escape') setEditing(null)
            }} />
        )}
      </div>
      {error && <p className="banner error" role="alert">{error}</p>}
      <h2>친구 {count > 0 ? count : ''}</h2>
      {count === 0 && <p className="note pane-empty">친구가 없어요. 아래에서 친구 추가를 해 주세요.</p>}
      <ul className="roomlist" aria-label="친구 목록" onKeyDown={arrowFocus}>
        {list.map((room) => (
          <li key={room.id}>
            <button type="button" className="roomrow" data-item data-friend={room.id}
              aria-current={room.id === current ? 'true' : undefined} onClick={() => onOpen(room.id)}>
              <Avatar src={room.id === PRIMARY_ROOM ? face : null} name={room.name} tone={toneOf(room.characterId)} size={44} />
              <span className="text">
                <span className="top"><strong>{room.name}</strong></span>
                <span className="bottom">
                  <span className={`preview${room.ok ? '' : ' bad'}`}>
                    {room.ok ? statusText(room.presence) || room.intro : '데이터를 열 수 없어요'}
                  </span>
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {addable.length > 0 && (
        <section aria-label="친구 추가">
          <h2>친구 추가</h2>
          <ul className="roomlist">
            {addable.map((template) => (
              <li key={template.id} className="addrow">
                <Avatar name={template.name} tone={toneOf(template.id)} size={44} />
                <span className="text">
                  <span className="top"><strong>{template.name}</strong></span>
                  <span className="intro">{template.intro}</span>
                </span>
                <button type="button" disabled={!!adding} aria-label={`${template.name} 추가`}
                  onClick={() => void add(template.id)}>{adding === template.id ? '추가하는 중…' : '추가'}</button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
