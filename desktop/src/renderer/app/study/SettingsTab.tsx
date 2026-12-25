/** 설정: 앱 이름, 모델 연결, 조용한 시간·호출 상한, 알림과 화면, 검색 모델, 데이터. */
import { useState } from 'react'
import type { EngineSettings, MainState, StudyRequest } from '../../../shared/ipc'
import { APP_NAME_MAX, DEFAULT_APP_NAME, josa, validAppName } from '../../../shared/names'
import { useNames } from '../../shared/names'
import { Confirm } from '../../shared/ui/Confirm'
import { ModelsPanel } from '../ModelsPanel'
import { ask, useLoaded } from './api'
import { ConnectionForm } from './ConnectionForm'
import { NameField, nameError } from './NameField'

type Changes = Extract<StudyRequest, { op: 'engine.update' }>['changes']
const WIPE_PHRASE = '모두 지우기'

export function SettingsTab({ state, onError }: { state: MainState; onError: (message: string) => void }) {
  // 함께 쓰는 설정도 엔진에는 친구의 요청으로 읽고 쓴다. 열려 있는 첫 친구를 쓴다.
  const room = Object.values(state.rooms).find((entry) => entry.ok)
  const roomId = room?.id ?? ''
  const { data: settings, setData } = useLoaded({ op: 'engine.settings', roomId },
    room?.conversation.connected ? `${roomId}:${room.conversation.sessionEpoch}` : null, onError)
  const [saved, setSaved] = useState('')
  const [wiping, setWiping] = useState(false)
  const { character, app } = useNames()

  /** 실패하면 이유를 돌려준다. */
  async function rename(request: StudyRequest): Promise<string | null> {
    const result = await window.companion.study!.request(request)
    return result.ok ? null : nameError(result.error)
  }

  async function update(changes: Changes) {
    const result = await ask({ op: 'engine.update', roomId, changes }, onError)
    if (result) setData(result.data)
    setSaved(result ? '저장됨' : '')
  }

  async function exportData() {
    const result = await ask({ op: 'data.export' }, onError)
    if (result?.data) setSaved('내보냈어요.')
  }

  return (
    <div>
      <section>
        <h2>앱 이름</h2>
        <NameField label="앱 이름" value={app} validate={validAppName} invalid={nameError(undefined, APP_NAME_MAX)}
          save={(appName) => rename({ op: 'app.update', changes: { appName } })} />
        <p className="note left">Windows 앱 목록에는 {DEFAULT_APP_NAME}로 보여요.</p>
      </section>
      <section>
        <h2>모델 연결</h2>
        <ConnectionForm app={state.app} onError={onError} />
      </section>
      {settings && <Shared settings={settings} update={(changes) => void update(changes)} />}
      <label className="check">
        <input type="checkbox" checked={state.call.prefs.ringSound} onChange={(event) =>
          void window.companion.call!.prefs({ ringSound: event.target.checked })} />
        전화 벨소리
      </label>
      <section>
        <h2>알림과 화면</h2>
        <label className="check">
          <input type="checkbox" checked={state.app.notificationPreview} onChange={(event) =>
            void ask({ op: 'app.update', changes: { notificationPreview: event.target.checked } }, onError)} />
          알림에 메시지 내용 보이기
        </label>
        <label className="check">
          <input type="checkbox" checked={state.app.doNotDisturb} onChange={(event) =>
            void ask({ op: 'app.update', changes: { doNotDisturb: event.target.checked } }, onError)} />
          방해 금지
        </label>
        {state.features.feed && <label className="check">
          <input type="checkbox" checked={state.app.feedNotification} onChange={(event) =>
            void ask({ op: 'app.update', changes: { feedNotification: event.target.checked } }, onError)} />
          {josa(character, '이/가')} 새 글을 올리면 알림
        </label>}
        <label>테마
          <select value={state.app.theme} onChange={(event) => void ask(
            { op: 'app.update', changes: { theme: event.target.value as MainState['app']['theme'] } }, onError)}>
            <option value="system">Windows 설정 따르기</option>
            <option value="light">밝게</option>
            <option value="dark">어둡게</option>
          </select>
        </label>
      </section>
      <ModelsPanel models={state.models} />
      <section>
        <h2>내 데이터</h2>
        <div className="row">
          <button type="button" onClick={() => void exportData()}>데이터 내보내기</button>
          <button type="button" className="danger" onClick={() => setWiping(true)}>모두 지우기</button>
        </div>
      </section>
      <p role="status" className="note">{saved}</p>
      {wiping && <Wipe onClose={() => setWiping(false)} onError={onError} />}
    </div>
  )
}

/** 모든 친구에게 함께 적용되는 값. 어느 친구의 요청으로 바꿔도 같다. */
function Shared({ settings, update }: { settings: EngineSettings; update: (changes: Changes) => void }) {
  const { proactive, usage } = settings
  return (
    <section>
      <h2>모든 친구</h2>
      <div className="row">
        <label>조용한 시간 시작
          <input type="time" defaultValue={proactive.quiet_start}
            onBlur={(event) => event.target.value && update({ proactive: { quiet_start: event.target.value } })} />
        </label>
        <label>끝
          <input type="time" defaultValue={proactive.quiet_end}
            onBlur={(event) => event.target.value && update({ proactive: { quiet_end: event.target.value } })} />
        </label>
      </div>
      <label>하루 모델 호출 상한
        <input type="number" min={0} max={100000} defaultValue={usage.daily_call_limit} onBlur={(event) => {
          const value = event.target.valueAsNumber
          if (Number.isInteger(value) && value >= 0 && value <= 100_000) update({ usage: { daily_call_limit: value } })
        }} />
      </label>
    </section>
  )
}

function Wipe({ onClose, onError }: { onClose: () => void; onError: (message: string) => void }) {
  const [phrase, setPhrase] = useState('')
  const [clearKey, setClearKey] = useState(false)
  return (
    <Confirm title="모두 지울까요?" confirm="지우기" disabled={phrase !== WIPE_PHRASE} onCancel={onClose}
      onConfirm={() => void ask({ op: 'data.wipe', clearKey }, onError).then(onClose)}>
      <p>모든 친구의 대화와 기억, 설정을 지우고 처음 상태로 돌려요. 되돌릴 수 없어요. 검색 모델은 남아요. 필요하면 먼저 데이터를 내보내 주세요.</p>
      <label className="check">
        <input type="checkbox" checked={clearKey} onChange={(event) => setClearKey(event.target.checked)} />
        API 키도 지우고 처음부터 시작
      </label>
      <label>확인하려면 “{WIPE_PHRASE}”를 입력해 주세요.
        <input value={phrase} onChange={(event) => setPhrase(event.target.value)} />
      </label>
    </Confirm>
  )
}
