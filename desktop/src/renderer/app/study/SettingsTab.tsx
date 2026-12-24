/** 설정: 이름, 모델 연결, 연락(먼저 연락·조용한 시간·답장 속도·전화), 알림과 화면, 검색 모델, 데이터. */
import { useState } from 'react'
import type { EngineSettings, MainState, StudyRequest } from '../../../shared/ipc'
import { APP_NAME_MAX, DEFAULT_APP_NAME, josa, validAppName, validName } from '../../../shared/names'
import { useNames } from '../../shared/names'
import { Confirm } from '../../shared/ui/Confirm'
import { ModelsPanel } from '../ModelsPanel'
import { ask, useLoaded } from './api'
import { ConnectionForm } from './ConnectionForm'
import { NameField, nameError } from './NameField'

type Changes = Extract<StudyRequest, { op: 'engine.update' }>['changes']
const WIPE_PHRASE = '모두 지우기'

export function SettingsTab({ state, onError }: { state: MainState; onError: (message: string) => void }) {
  const { data: settings, setData } = useLoaded({ op: 'engine.settings' }, state.engine.sessionEpoch, onError)
  const [saved, setSaved] = useState('')
  const [wiping, setWiping] = useState(false)
  const { character, app } = useNames()

  /** 실패하면 이유를 돌려준다. */
  async function rename(request: StudyRequest): Promise<string | null> {
    const result = await window.companion.study!.request(request)
    return result.ok ? null : nameError(result.error)
  }

  async function update(changes: Changes) {
    const result = await ask({ op: 'engine.update', changes }, onError)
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
        <h2>이름</h2>
        <NameField label="캐릭터 이름" value={character} disabled={state.engine.phase !== 'ready'}
          validate={validName} invalid={nameError()}
          save={(name) => rename({ op: 'engine.update', changes: { character: { name } } })} />
        <NameField label="앱 이름" value={app} validate={validAppName} invalid={nameError(undefined, APP_NAME_MAX)}
          save={(appName) => rename({ op: 'app.update', changes: { appName } })} />
        <p className="note left">Windows 앱 목록에는 {DEFAULT_APP_NAME}로 보여요.</p>
      </section>
      <section>
        <h2>모델 연결</h2>
        <ConnectionForm app={state.app} onError={onError} />
      </section>
      {settings && <Contact video={state.features.video} settings={settings} update={(changes) => void update(changes)} />}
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

function Contact({ settings, video, update }: { settings: EngineSettings; video: boolean; update: (changes: Changes) => void }) {
  const { proactive, world, calls, usage } = settings
  const { character } = useNames()
  const count = (value: number, max: number) => Number.isInteger(value) && value >= 0 && value <= max
  return (
    <section>
      <h2>연락</h2>
      <label className="check">
        <input type="checkbox" checked={proactive.enabled}
          onChange={(event) => update({ proactive: { enabled: event.target.checked } })} />
        {josa(character, '이/가')} 먼저 메시지를 보내요
      </label>
      <label>하루에 먼저 보내는 횟수
        <input type="number" min={0} max={24} defaultValue={proactive.max_per_day} onBlur={(event) => {
          const value = event.target.valueAsNumber
          if (count(value, 24)) update({ proactive: { max_per_day: value } })
        }} />
      </label>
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
        {josa(character, '이/가')} 전화해도 돼요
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
      <label>하루 모델 호출 상한
        <input type="number" min={0} max={100000} defaultValue={usage.daily_call_limit} onBlur={(event) => {
          const value = event.target.valueAsNumber
          if (count(value, 100_000)) update({ usage: { daily_call_limit: value } })
        }} />
      </label>
    </section>
  )
}

function Wipe({ onClose, onError }: { onClose: () => void; onError: (message: string) => void }) {
  const [phrase, setPhrase] = useState('')
  const [clearKey, setClearKey] = useState(false)
  const { character } = useNames()
  return (
    <Confirm title="모두 지울까요?" confirm="지우기" disabled={phrase !== WIPE_PHRASE} onCancel={onClose}
      onConfirm={() => void ask({ op: 'data.wipe', clearKey }, onError).then(onClose)}>
      <p>대화, 기억, {josa(character, '과/와')}의 관계, 설정을 모두 지워요. 되돌릴 수 없어요. 검색 모델은 남아요. 필요하면 먼저 데이터를 내보내 주세요.</p>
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
