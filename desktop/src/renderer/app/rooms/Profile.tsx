/** 프로필: 대화·통화, 기억과 기록, 이름과 알림, 그 친구가 먼저 하는 연락, 대화 새로 시작·내보내기·친구 삭제. */
import { useState } from 'react'
import type { Features } from '../../../shared/features'
import type { StudyRequest } from '../../../shared/ipc'
import { validName } from '../../../shared/names'
import type { Room } from '../../../shared/rooms'
import { Avatar } from '../../shared/ui/Avatar'
import { Button } from '../../shared/ui/Button'
import { NumberInput, Segmented, Switch, TimeRange } from '../../shared/ui/controls'
import { Group, LinkRow, SettingRow } from '../../shared/ui/Rows'
import { presenceText } from '../profile'
import { useLoaded } from '../study/api'
import { NameField, nameError } from '../study/NameField'
import { Broken } from './Broken'
import { EndDialog, type Ending } from './EndDialog'

type Changes = Extract<StudyRequest, { op: 'engine.update' }>['changes']

const PACES = [{ value: 'realistic', label: '현실적' }, { value: 'fast', label: '빠름' }] as const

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
  const [ending, setEnding] = useState<Ending | null>(null)
  /** 새로 시작과 삭제의 결과. */
  const [ended, setEnded] = useState<{ kind: Ending; error: string } | null>(null)
  const open = (kind: Ending) => { setEnded(null); setEnding(kind) }
  const dialog = ending && (
    <EndDialog room={room} kind={ending} onClose={() => setEnding(null)} onError={(error) => setEnded({ kind: ending, error })}
      onDone={() => (ending === 'remove' ? onRemoved() : setEnded({ kind: ending, error: '' }))} />
  )
  const who = (
    <div className="person">
      <Avatar src={face} size={80} />
      <div>
        <h2>{room.name}</h2>
        <p>{room.intro}</p>
        {room.ok && <p className="now">{presenceText(room.presence)}</p>}
      </div>
    </div>
  )
  if (!room.ok) {
    return (
      <section className="profile broken" aria-label={`${room.name} 프로필`}>
        <Broken room={room} error={ended?.error ?? ''} onRemove={() => open('remove')} />
        {dialog}
      </section>
    )
  }
  return (
    <section className="profile column-body" aria-label={`${room.name} 프로필`}>
      {who}
      <div className="person-actions">
        <Button kind="primary" large icon="message-circle" onClick={onChat}>대화</Button>
        <Button large icon="phone" onClick={() => onCall(false)}>음성 통화</Button>
        {features.video && <Button large icon="video" onClick={() => onCall(true)}>영상 통화</Button>}
      </div>
      <Group title="기록">
        <LinkRow name="기억" onClick={onDrawer} />
        <LinkRow name="대화 기록" onClick={onHistory} />
      </Group>
      <Settings room={room} video={features.video} />
      <Group title="데이터 관리">
        <Export room={room} />
        <SettingRow name="대화 초기화" desc={<Ended result={ended?.kind === 'reset' ? ended : null}>대화와 기억이 모두 삭제되고 복구할 수 없어요. 친구는 목록에 남아요.</Ended>}>
          <Button kind="danger" aria-label="대화 초기화" onClick={() => open('reset')}>초기화…</Button>
        </SettingRow>
        <SettingRow name="친구 삭제" desc={<Ended result={ended?.kind === 'remove' ? ended : null}>대화와 기억이 모두 삭제되고 복구할 수 없어요.</Ended>}>
          <Button kind="danger" aria-label="친구 삭제" onClick={() => open('remove')}>삭제…</Button>
        </SettingRow>
      </Group>
      {dialog}
    </section>
  )
}

function Ended({ result, children }: { result: { error: string } | null; children: string }) {
  if (!result) return children
  return result.error ? <span className="bad" role="alert">{result.error}</span> : <span role="status">초기화했어요.</span>
}

function Export({ room }: { room: Room }) {
  const [status, setStatus] = useState('')
  async function run() {
    const result = await window.companion.study!.request({ op: 'data.export', roomId: room.id })
    if (!result.ok) setStatus(result.error.userMessage)
    else if (result.data) setStatus('내보냈어요.')
  }
  return (
    <SettingRow name="내보내기" desc="대화와 기억을 파일로 저장해요.">
      <span className="unit" role="status">{status}</span>
      <Button aria-label="내보내기" onClick={() => void run()}>내보내기</Button>
    </SettingRow>
  )
}

/** 캐릭터마다 다른 설정. 조용한 시간과 호출 상한은 앱 설정에 있다. 엔진과 이어지지 않았으면 꺼 두고 이유를 적는다. */
function Settings({ room, video }: { room: Room; video: boolean }) {
  const [error, setError] = useState('')
  const ready = room.conversation.connected
  const { data, setData } = useLoaded({ op: 'engine.settings', roomId: room.id }, ready ? room.conversation.sessionEpoch : null, setError)
  const settings = ready ? data : null
  const off = !settings
  async function update(changes: Changes): Promise<string | null> {
    const result = await window.companion.study!.request({ op: 'engine.update', roomId: room.id, changes })
    if (!result.ok) return result.error.userMessage
    setData(result.data)
    return null
  }
  async function rename(name: string | null): Promise<string | null> {
    const result = await window.companion.study!.request({ op: 'engine.update', roomId: room.id, changes: { character: { name } } })
    return result.ok ? null : nameError(result.error)
  }
  async function prefs(change: { pinned?: boolean; muted?: boolean }): Promise<string | null> {
    const result = await window.companion.rooms!.request({ op: 'prefs', roomId: room.id, ...change })
    return result.ok ? null : result.error.userMessage
  }
  const proactive = settings?.proactive
  const calls = settings?.calls
  const reason = !ready ? '연결된 후 변경할 수 있어요.' : error || '불러오는 중…'
  return (
    <>
      <Group title="채팅 설정">
        <NameField label="캐릭터 이름" value={room.name} disabled={!ready} validate={validName} invalid={nameError()} save={rename} />
        <SettingRow name="알림">
          {(save) => <Switch checked={!room.muted} onChange={(on) => void save(prefs({ muted: !on }))} />}
        </SettingRow>
        <SettingRow name="상단 고정">
          {(save) => <Switch checked={room.pinned} onChange={(pinned) => void save(prefs({ pinned }))} />}
        </SettingRow>
        <SettingRow name="답장 속도" desc={off ? reason : '현실적으로 설정하면 상대 일정에 따라 답장이 늦을 수 있어요.'} off={off} wide>
          {(save) => <Segmented value={settings?.world.reply_pace ?? 'realistic'} options={PACES} disabled={off}
            onChange={(reply_pace) => void save(update({ world: { reply_pace } }))} />}
        </SettingRow>
      </Group>
      <Group title="연락 설정" foot={off ? reason : '선톡 제한 시간은 설정 > 알림에서 변경할 수 있어요.'}>
        <SettingRow name="선톡 허용" off={off}>
          {(save) => <Switch checked={!!proactive?.enabled} disabled={off} onChange={(enabled) => void save(update({ proactive: { enabled } }))} />}
        </SettingRow>
        <SettingRow name="하루 최대 선톡 횟수" off={!proactive?.enabled}>
          {(save) => <NumberInput min={0} max={24} unit="회" value={proactive?.max_per_day ?? null} disabled={!proactive?.enabled} save={save}
            commit={(max_per_day) => update({ proactive: { max_per_day } })} />}
        </SettingRow>
        <SettingRow name="전화 수신 허용" off={off}>
          {(save) => <Switch checked={!!calls?.enabled} disabled={off} onChange={(enabled) => void save(update({ calls: { enabled } }))} />}
        </SettingRow>
        <SettingRow name="전화 수신 시간" off={!calls?.enabled} wide>
          {(save) => <TimeRange name="전화 수신 시간" from={calls?.from ?? ''} to={calls?.to ?? ''} disabled={!calls?.enabled} save={save}
            commit={(change) => update({ calls: change })} />}
        </SettingRow>
        {video && (
          <SettingRow name="저녁에는 영상 통화로 걸기" off={!calls?.enabled}>
            {(save) => <Switch checked={!!calls?.video} disabled={!calls?.enabled} onChange={(on) => void save(update({ calls: { video: on } }))} />}
          </SettingRow>
        )}
      </Group>
    </>
  )
}
