/** 프로필: 대화·통화·기억 서랍, 이름, 그 친구와의 연락 설정, 대화 새로 시작·내보내기·친구 삭제. */
import { useState } from 'react'
import type { Features } from '../../../shared/features'
import type { EngineSettings, StudyRequest } from '../../../shared/ipc'
import { josa, validName } from '../../../shared/names'
import type { Room } from '../../../shared/rooms'
import { presenceText } from '../profile'
import { Avatar } from '../../shared/ui/Avatar'
import { Icon } from '../../shared/ui/Icon'
import { ask, useLoaded } from '../study/api'
import { NameField, nameError } from '../study/NameField'
import { Broken } from './Broken'
import { EndDialog, type Ending } from './EndDialog'

type Changes = Extract<StudyRequest, { op: 'engine.update' }>['changes']

export function Profile({ room, face, features, onChat, onCall, onDrawer, onHistory, onRemoved }: {
  room: Room
  face: string | null
  features: Features
  onChat: () => void
  onCall: (video: boolean) => void
  onDrawer: () => void
  onHistory: () => void
  onRemoved: () => void
}) {
  const [error, setError] = useState('')
  const [saved, setSaved] = useState('')
  const [ending, setEnding] = useState<Ending | null>(null)
  const ready = room.conversation.connected
  const { data: settings, setData } = useLoaded({ op: 'engine.settings', roomId: room.id },
    ready ? room.conversation.sessionEpoch : null, setError)

  async function update(changes: Changes) {
    const result = await ask({ op: 'engine.update', roomId: room.id, changes }, setError)
    if (result) setData(result.data)
    setSaved(result ? '저장됨' : '')
  }
  async function rename(name: string | null): Promise<string | null> {
    const result = await window.companion.study!.request({ op: 'engine.update', roomId: room.id, changes: { character: { name } } })
    return result.ok ? null : nameError(result.error)
  }
  const prefs = (change: { pinned?: boolean; muted?: boolean }) =>
    void window.companion.rooms!.request({ op: 'prefs', roomId: room.id, ...change })

  return (
    <section className="profile" aria-label={`${room.name} 프로필`}>
      <div className="card">
        <Avatar src={face} size={96} />
        <h2>{room.name}</h2>
        <p>{room.intro}</p>
        {room.ok && <p className="note">{presenceText(room.presence)}</p>}
        {room.ok && (
          <div className="actions">
            <button type="button" className="primary" onClick={onChat}><Icon name="message-circle" size={16} />대화</button>
            <button type="button" onClick={() => onCall(false)}><Icon name="phone" size={16} />음성 통화</button>
            {features.video && <button type="button" onClick={() => onCall(true)}><Icon name="video" size={16} />영상 통화</button>}
            <button type="button" onClick={onDrawer}><Icon name="book-open" size={16} />기억 서랍</button>
            <button type="button" onClick={onHistory}>날짜별 기록</button>
          </div>
        )}
      </div>
      {error && <p className="banner error" role="alert">{error}</p>}
      {!room.ok && <Broken room={room} onRemove={() => setEnding('remove')} />}
      {room.ok && (
        <>
          <section>
            <h2>이름</h2>
            <NameField label="캐릭터 이름" value={room.name} disabled={!ready} validate={validName} invalid={nameError()} save={rename} />
          </section>
          <section>
            <h2>알림</h2>
            <label className="check">
              <input type="checkbox" checked={room.muted} onChange={(event) => prefs({ muted: event.target.checked })} />
              이 방의 알림 끄기
            </label>
            <label className="check">
              <input type="checkbox" checked={room.pinned} onChange={(event) => prefs({ pinned: event.target.checked })} />
              채팅 목록 위에 고정
            </label>
          </section>
          {settings && <Contact name={room.name} video={features.video} settings={settings} update={(changes) => void update(changes)} />}
          <p role="status" className="note">{saved}</p>
          <section>
            <h2>대화와 데이터</h2>
            <div className="row">
              <button type="button" onClick={() => void ask({ op: 'data.export', roomId: room.id }, setError)
                .then((result) => result?.data && setSaved('내보냈어요.'))}>내보내기</button>
              <button type="button" className="danger" onClick={() => setEnding('reset')}>대화 새로 시작</button>
              <button type="button" className="danger" onClick={() => setEnding('remove')}>친구 삭제</button>
            </div>
          </section>
        </>
      )}
      {ending && <EndDialog room={room} kind={ending} onClose={() => setEnding(null)} onError={setError}
        onDone={() => (ending === 'remove' ? onRemoved() : setSaved('새로 시작했어요.'))} />}
    </section>
  )
}

/** 캐릭터마다 다른 설정: 먼저 연락, 답장 속도, 전화. 조용한 시간과 호출 상한은 앱 설정에 있다. */
function Contact({ name, settings, video, update }: {
  name: string; settings: EngineSettings; video: boolean; update: (changes: Changes) => void
}) {
  const { proactive, world, calls } = settings
  return (
    <section>
      <h2>연락</h2>
      <label className="check">
        <input type="checkbox" checked={proactive.enabled}
          onChange={(event) => update({ proactive: { enabled: event.target.checked } })} />
        {josa(name, '이/가')} 먼저 메시지를 보내요
      </label>
      <label>하루에 먼저 보내는 횟수
        <input type="number" min={0} max={24} defaultValue={proactive.max_per_day} onBlur={(event) => {
          const value = event.target.valueAsNumber
          if (Number.isInteger(value) && value >= 0 && value <= 24) update({ proactive: { max_per_day: value } })
        }} />
      </label>
      <label>답장 속도
        <select value={world.reply_pace}
          onChange={(event) => update({ world: { reply_pace: event.target.value as 'realistic' | 'fast' } })}>
          <option value="realistic">현실적 (바쁘면 늦게 읽어요)</option>
          <option value="fast">빠르게</option>
        </select>
      </label>
      <label className="check">
        <input type="checkbox" checked={calls.enabled}
          onChange={(event) => update({ calls: { enabled: event.target.checked } })} />
        {josa(name, '이/가')} 전화해도 돼요
      </label>
      {calls.enabled && (
        <>
          <div className="row">
            <label>전화 허용 시작
              <input type="time" defaultValue={calls.from}
                onBlur={(event) => event.target.value && update({ calls: { from: event.target.value } })} />
            </label>
            <label>끝
              <input type="time" defaultValue={calls.to}
                onBlur={(event) => event.target.value && update({ calls: { to: event.target.value } })} />
            </label>
          </div>
          {video && <label className="check">
            <input type="checkbox" checked={calls.video}
              onChange={(event) => update({ calls: { video: event.target.checked } })} />
            저녁에는 영상 통화로 걸 수 있어요
          </label>}
        </>
      )}
    </section>
  )
}
