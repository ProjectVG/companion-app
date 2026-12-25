/** 첫 실행: 환영 → API 키 → 검색 모델 → 알림 및 연락. 끝내면 메시지 화면에서 캐릭터의 첫 인사를 본다. */
import { useState, type ReactNode } from 'react'
import type { MainState } from '../../shared/ipc'
import { fillName, josa, validName } from '../../shared/names'
import { PORTRAIT_NOTICE } from '../../shared/portrait'
import { PRIMARY_ROOM } from '../../shared/rooms'
import { NamesContext, useNames } from '../shared/names'
import { Button } from '../shared/ui/Button'
import { Switch, TimeRange } from '../shared/ui/controls'
import { Logo } from '../shared/ui/Logo'
import { Strip } from '../shared/ui/Pane'
import { Group, SettingRow } from '../shared/ui/Rows'
import { ModelsPanel } from './ModelsPanel'
import { ask } from './study/api'
import { ConnectionForm } from './study/ConnectionForm'
import { nameError } from './study/NameField'
import { aiNotice } from './study/pages'

const STEPS = 4

export function Onboarding({ state }: { state: MainState }) {
  const [step, setStep] = useState(0)
  const [error, setError] = useState('')
  const [proactive, setProactive] = useState(true)
  const [quiet, setQuiet] = useState({ start: '23:00', end: '08:00' })
  const [calls, setCalls] = useState(false)
  const go = (to: number) => { setError(''); setStep(to) }
  const names = useNames()
  /** 첫 화면에서 고친 이름. 엔진이 아직 준비되지 않았으면 마지막에 함께 저장한다. */
  const [typed, setTyped] = useState<string | null>(null)
  const chosen = typed === null ? null : validName(typed)
  const name = chosen ?? names.character

  /** 저장에 성공했으면 true. */
  async function saveName(value: string): Promise<boolean> {
    const result = await window.companion.study!.request({ op: 'engine.update', roomId: PRIMARY_ROOM, changes: { character: { name: value } } })
    if (!result.ok) setError(nameError(result.error))
    return result.ok
  }

  async function start() {
    if (typed !== null && !chosen) return setError(nameError())
    if (chosen && chosen !== names.character && state.engine.phase === 'ready' && !(await saveName(chosen))) return
    go(1)
  }

  async function finish() {
    // 첫 화면에서 저장하지 못한 이름. 거부되면 이름을 다시 고치게 한다.
    if (chosen && chosen !== names.character && !(await saveName(chosen))) return setStep(0)
    const saved = await ask({ op: 'engine.update', roomId: PRIMARY_ROOM, changes: {
      proactive: { enabled: proactive, quiet_start: quiet.start, quiet_end: quiet.end },
      calls: { enabled: calls },
    } }, setError)
    if (saved) await ask({ op: 'app.update', changes: { onboarded: true } }, setError)
  }

  const waiting = state.engine.phase !== 'ready'
  const next: ReactNode = [
    <Button key="start" kind="primary" large autoFocus onClick={() => void start()}>시작하기</Button>,
    <Button key="key" kind={state.app.hasKey ? 'primary' : undefined} large onClick={() => go(2)}>{state.app.hasKey ? '다음' : '건너뛰기'}</Button>,
    <Button key="models" kind="primary" large onClick={() => go(3)}>다음</Button>,
    <Button key="finish" kind="primary" large disabled={waiting} onClick={() => void finish()}>완료</Button>,
  ][step]

  return (
    <NamesContext value={{ ...names, character: name }}>
      <main className="onboarding">
        {error && <Strip tone="error">{error}</Strip>}
        <div className="onboarding-body" key={step}>
          <section>
            {step === 0 && <Logo size={64} />}
            <p className="step">{STEPS}단계 중 {step + 1}단계</p>
            {step === 0 && (
              <>
                <h1>페르소나와 음성으로 대화하는 AI 채팅</h1>
                <p className="lead">{names.app}에서 <strong>{name}</strong>{josa(name, '과/와').slice(name.length)} 대화할 수 있어요. {fillName(state.app.lines.intro, name)}</p>
                <Group title="첫 번째 친구" foot="이름은 나중에 프로필에서 변경할 수 있어요.">
                  <SettingRow name="이름" wide>
                    <input className="text" aria-label="이름" value={typed ?? names.character} onChange={(event) => setTyped(event.target.value)}
                      onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) void start() }} />
                  </SettingRow>
                </Group>
              </>
            )}
            {step === 1 && (
              <>
                <h1>AI 연결</h1>
                <p className="lead">답장을 생성하려면 OpenAI API 키가 필요해요. 사용량에 따라 요금이 청구돼요.</p>
                <ConnectionForm app={state.app} />
                <p className="lead">{PORTRAIT_NOTICE} 설정의 AI 연결에서 끌 수 있어요.</p>
              </>
            )}
            {step === 2 && (
              <>
                <h1>기억 검색 설치</h1>
                <p className="lead">다운로드 중에도 다음 단계로 이동할 수 있어요. 설치가 끝나야 답장을 받을 수 있어요.</p>
                <ModelsPanel models={state.models} />
              </>
            )}
            {step === 3 && (
              <>
                <h1>알림 및 연락</h1>
                <p className="lead">선톡과 전화를 받을지 설정해요. 나중에 변경할 수 있어요.</p>
                <Group title="메시지">
                  <SettingRow name="선톡 허용"><Switch checked={proactive} onChange={setProactive} /></SettingRow>
                  <SettingRow name="선톡 제한 시간" desc="이 시간에는 선톡이 오지 않아요." wide>
                    {(save) => <TimeRange name="선톡 제한 시간" from={quiet.start} to={quiet.end} save={(job) => save(job, true)}
                      commit={async ({ from, to }) => { setQuiet((now) => ({ start: from ?? now.start, end: to ?? now.end })); return null }} />}
                  </SettingRow>
                </Group>
                <Group title="전화">
                  <SettingRow name="전화 수신 허용"><Switch checked={calls} onChange={setCalls} /></SettingRow>
                </Group>
                {waiting && <p className="lead" role="status">앱을 준비하고 있어요. 준비가 끝나면 시작할 수 있어요.</p>}
              </>
            )}
            {step > 0 && <p className="ai-notice">{aiNotice(name, state.features.feed)}</p>}
          </section>
        </div>
        <footer>
          <div>
            {step > 0 ? <Button kind="quiet" large onClick={() => go(step - 1)}>이전</Button> : <span />}
            {next}
          </div>
        </footer>
      </main>
    </NamesContext>
  )
}
