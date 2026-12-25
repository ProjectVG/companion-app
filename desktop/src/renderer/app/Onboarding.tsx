/** 첫 실행: 환영 → API 키 → 검색 모델 → 연락 방식. 끝내면 메시지 화면에서 캐릭터의 첫 인사를 본다. */
import { useState } from 'react'
import type { MainState } from '../../shared/ipc'
import { fillName, josa, validName } from '../../shared/names'
import { PRIMARY_ROOM } from '../../shared/rooms'
import { NamesContext, useNames } from '../shared/names'
import { Logo } from '../shared/ui/Logo'
import { ModelsPanel } from './ModelsPanel'
import { ask } from './study/api'
import { ConnectionForm } from './study/ConnectionForm'
import { aiNotice } from './study/InfoTab'
import { nameError } from './study/NameField'

export function Onboarding({ state }: { state: MainState }) {
  const [step, setStep] = useState(0)
  const [error, setError] = useState('')
  const [proactive, setProactive] = useState(true)
  const [quiet, setQuiet] = useState({ start: '23:00', end: '08:00' })
  const [calls, setCalls] = useState(false)
  const next = () => { setError(''); setStep(step + 1) }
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
    next()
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

  return (
    <NamesContext value={{ ...names, character: name }}>
    <main className="onboarding">
      {step === 0 && (
        <section>
          <Logo size={72} />
          <h1>페르소나와 음성으로 대화하는 AI 채팅</h1>
          <p className="partner">{names.app}에서 처음 만날 상대는 <strong>{name}</strong>입니다. {fillName(state.app.lines.intro, name)}</p>
          <label>이름
            <input value={typed ?? names.character} onChange={(event) => setTyped(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) void start() }} />
          </label>
          <p className="note">이름은 나중에 설정에서 바꿀 수 있어요.</p>
          <button type="button" className="primary" autoFocus onClick={() => void start()}>시작하기</button>
        </section>
      )}
      {step === 1 && (
        <section>
          <h1>모델 연결</h1>
          <p>{name}의 말을 만들 OpenAI API 키가 필요해요. 키는 이 PC에 암호화해 저장해요. 사용한 만큼 요금이 나가요.</p>
          <ConnectionForm app={state.app} onError={setError} />
          <button type="button" className={state.app.hasKey ? 'primary' : 'quiet'} onClick={next}>
            {state.app.hasKey ? '다음' : '나중에 넣기'}
          </button>
        </section>
      )}
      {step === 2 && (
        <section>
          <h1>기억 준비</h1>
          <ModelsPanel models={state.models} />
          <p className="note">받는 동안에도 다음으로 넘어갈 수 있어요. 준비가 끝나야 {josa(name, '이/가')} 답할 수 있어요.</p>
          <button type="button" className="primary" onClick={next}>다음</button>
        </section>
      )}
      {step === 3 && (
        <section>
          <h1>연락 방식</h1>
          <label className="check">
            <input type="checkbox" checked={proactive} onChange={(event) => setProactive(event.target.checked)} />
            {josa(name, '이/가')} 먼저 메시지를 보내요
          </label>
          <div className="row">
            <label>조용한 시간 시작
              <input type="time" value={quiet.start} onChange={(event) => setQuiet({ ...quiet, start: event.target.value })} />
            </label>
            <label>끝
              <input type="time" value={quiet.end} onChange={(event) => setQuiet({ ...quiet, end: event.target.value })} />
            </label>
          </div>
          <label className="check">
            <input type="checkbox" checked={calls} onChange={(event) => setCalls(event.target.checked)} />
            {josa(name, '이/가')} 전화해도 돼요
          </label>
          <button type="button" className="primary" disabled={!quiet.start || !quiet.end || state.engine.phase !== 'ready'}
            onClick={() => void finish()}>{name} 만나기</button>
        </section>
      )}
      {error && <p className="banner error" role="alert">{error}</p>}
      {step > 0 && <p className="note">{aiNotice(name, state.features.feed)}</p>}
    </main>
    </NamesContext>
  )
}
