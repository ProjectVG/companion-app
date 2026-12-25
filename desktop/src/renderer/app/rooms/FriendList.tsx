/** 친구: 맨 위 내 이름(화면에만 쓴다), 캐릭터 목록, 준비된 캐릭터 추가. */
import { useEffect, useState } from 'react'
import { PORTRAIT_NOTICE } from '../../../shared/portrait'
import { MY_NAME_MAX, toneOf, type Room, type Template } from '../../../shared/rooms'
import { statusText } from '../profile'
import { Avatar } from '../../shared/ui/Avatar'
import { Button } from '../../shared/ui/Button'
import { ListItem } from '../../shared/ui/ListItem'
import { Strip } from '../../shared/ui/Pane'
import { arrowFocus } from './arrowFocus'

export function FriendList({ rooms, current, charges, ready, onOpen, onAdded }: {
  rooms: Record<string, Room>
  current: string
  /** 추가하면 프로필 이미지를 만든다(요금). */
  charges: boolean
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
  const myFace = <Avatar name={me || '나'} tone={0} size={44} />
  return (
    <>
      {error && <Strip tone="error" actions={<Button kind="quiet" onClick={() => setError('')}>닫기</Button>}>{error}</Strip>}
      <div className="items">
        {editing === null ? (
          <ListItem media={myFace} title={me || '내 이름 설정'} sub={me ? '나' : '이 앱에서만 표시돼요'} disabled={!ready}
            aria-label={me ? `내 이름 ${me}, 변경` : '내 이름 설정'} onClick={() => setEditing(me)} />
        ) : (
          <ListItem media={myFace} title="내 이름" sub="이 앱에서만 표시돼요" trailing={(
            <input className="my-name" autoFocus value={editing} maxLength={MY_NAME_MAX} aria-label="내 이름"
              onChange={(event) => setEditing(event.target.value)} onBlur={() => void saveMe()}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur()
                if (event.key === 'Escape') setEditing(null)
              }} />
          )} />
        )}
      </div>
      <h2 className="list-title">친구 {count > 0 ? count : ''}</h2>
      {count === 0 && <p className="list-note">친구가 없어요. 아래에서 추가해 주세요.</p>}
      <ul className="items" aria-label="친구 목록" onKeyDown={arrowFocus}>
        {list.map((room) => (
          <li key={room.id}>
            <ListItem data-friend={room.id} current={room.id === current} onClick={() => onOpen(room.id)}
              media={<Avatar src={room.face} name={room.name} tone={toneOf(room.characterId)} size={44} />}
              title={room.name} sub={room.ok ? statusText(room.presence) || room.intro : '데이터를 열 수 없어요'} subTone={room.ok ? undefined : 'bad'} />
          </li>
        ))}
      </ul>
      {addable.length > 0 && (
        <section aria-label="친구 추가">
          <h2 className="list-title">친구 추가</h2>
          {charges && <p className="list-note">{PORTRAIT_NOTICE}</p>}
          <ul className="items">
            {addable.map((template) => (
              <li key={template.id}>
                <ListItem className="addrow" title={template.name} sub={template.intro}
                  media={<Avatar name={template.name} tone={toneOf(template.id)} size={44} />}
                  trailing={<Button disabled={!!adding} aria-label={`${template.name} 추가`}
                    onClick={() => void add(template.id)}>{adding === template.id ? '추가 중…' : '추가'}</Button>} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}
