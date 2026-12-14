/** 첫 실행: 환영 → API 키 → 검색 모델 → 연락 방식. 끝내면 메시지 화면에서 서하의 첫 인사를 본다. */
import { useState } from 'react'
import type { MainState } from '../../shared/ipc'
import { ModelsPanel } from './ModelsPanel'
import { ask } from './study/api'
import { ConnectionForm } from './study/ConnectionForm'
import { AI_NOTICE } from './study/InfoTab'

export function Onboarding({ state }: { state: MainState }) {
  const [step, setStep] = useState(0)
  const [error, setError] = useState('')
  const [proactive, setProactive] = useState(true)
  const [quiet, setQuiet] = useState({ start: '23:00', end: '08:00' })
  const [calls, setCalls] = useState(false)
  const next = () => { setError(''); setStep(step + 1) }

  async function finish() {
    const saved = await ask({ op: 'engine.update', changes: {
      proactive: { enabled: proactive, quiet_start: quiet.start, quiet_end: quiet.end },
      calls: { enabled: calls },
    } }, setError)
    if (saved) await ask({ op: 'app.update', changes: { onboarded: true } }, setError)
  }

  return (
    <main className="onboarding">
      {step === 0 && (
        <section>
          <h1>망원동에 사는 서하를 만나 볼래요?</h1>
          <p>서하는 자기 하루를 사는 친구예요. 바쁘면 늦게 읽고, 가끔 먼저 말을 걸어요.</p>
          <button type="button" className="primary" autoFocus onClick={next}>시작하기</button>
        </section>
      )}
      {step === 1 && (
        <section>
          <h1>모델 연결</h1>
          <p>서하의 말을 만들 OpenAI API 키가 필요해요. 키는 이 PC에 암호화해 저장해요. 사용한 만큼 요금이 나가요.</p>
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
          <p className="note">받는 동안에도 다음으로 넘어갈 수 있어요. 준비가 끝나야 서하가 답할 수 있어요.</p>
          <button type="button" className="primary" onClick={next}>다음</button>
        </section>
      )}
      {step === 3 && (
        <section>
          <h1>연락 방식</h1>
          <label className="check">
            <input type="checkbox" checked={proactive} onChange={(event) => setProactive(event.target.checked)} />
            서하가 먼저 메시지를 보내요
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
            서하가 전화해도 돼요 (통화 기능은 다음 버전에 생겨요)
          </label>
          <button type="button" className="primary" disabled={!quiet.start || !quiet.end || state.engine.phase !== 'ready'}
            onClick={() => void finish()}>서하 만나기</button>
        </section>
      )}
      {error && <p className="banner error" role="alert">{error}</p>}
      {step > 0 && <p className="note">{AI_NOTICE}</p>}
    </main>
  )
}
