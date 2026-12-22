/** 모델 연결: API 키와 모델 ID, 연결 확인. 첫 실행과 설정에서 같이 쓴다. */
import { useEffect, useState } from 'react'
import type { AppInfo, ModelCheckResult } from '../../../shared/ipc'
import { ask } from './api'

const CHECKS: Record<ModelCheckResult, string> = {
  ok: '연결됐어요.',
  auth_failed: 'API 키가 거절됐어요. 키를 확인해 주세요.',
  model_not_found: '모델을 사용할 수 없어요. 모델 ID를 확인해 주세요.',
  network: '인터넷에 연결할 수 없어요.',
  failed: '확인하지 못했어요. 잠시 뒤 다시 시도해 주세요.',
}

export function ConnectionForm({ app, onError }: { app: AppInfo; onError: (message: string) => void }) {
  const [key, setKey] = useState('')
  const [model, setModel] = useState(app.model)
  const [status, setStatus] = useState('')
  useEffect(() => setModel(app.model), [app.model])

  async function save() {
    setStatus('')
    if (model.trim() && model.trim() !== app.model
        && !(await ask({ op: 'app.update', changes: { model: model.trim() } }, onError))) return
    if (key.trim()) {
      if (!(await ask({ op: 'key.save', key: key.trim() }, onError))) return
      setKey('')
    }
    setStatus('저장했어요.')
  }

  async function check() {
    setStatus('확인하는 중…')
    const result = await ask({ op: 'model.check' }, onError)
    setStatus(result ? CHECKS[result.data] : '')
  }

  return (
    <form className="fields" onSubmit={(event) => { event.preventDefault(); void save() }}>
      <label>API 키
        <input type="password" value={key} autoComplete="off" placeholder={app.hasKey ? '저장돼 있어요 (바꿀 때만 입력)' : 'sk-…'}
          onChange={(event) => setKey(event.target.value)} />
      </label>
      <label>모델 ID
        <input value={model} spellCheck={false} onChange={(event) => setModel(event.target.value)} />
      </label>
      <div className="row">
        <button type="submit" className="primary" disabled={!key.trim() && model.trim() === app.model}>저장</button>
        <button type="button" disabled={!app.hasKey} onClick={() => void check()}>연결 확인</button>
        {app.hasKey && <button type="button" className="quiet" onClick={() => void ask({ op: 'key.clear' }, onError)}>키 지우기</button>}
        <span role="status">{status}</span>
      </div>
    </form>
  )
}
