/** 모델 연결: API 키와 모델 ID, 연결 확인. 첫 실행과 설정에서 같이 쓴다. 둘을 함께 확인해야 해서 여기만 "저장"이 있다. */
import { useEffect, useState } from 'react'
import type { AppInfo, ModelCheckResult } from '../../../shared/ipc'
import { Button } from '../../shared/ui/Button'
import { Group, SettingRow, StateText, useRow } from '../../shared/ui/Rows'
import { attempt } from './api'

const CHECKS: Record<ModelCheckResult, string> = {
  ok: '연결됐어요.',
  auth_failed: 'API 키가 거절됐어요. 키를 확인해 주세요.',
  model_not_found: '모델을 사용할 수 없어요. 모델 ID를 확인해 주세요.',
  network: '인터넷에 연결할 수 없어요.',
  failed: '확인하지 못했어요. 잠시 뒤 다시 시도해 주세요.',
}

type Status = { tone: 'ok' | 'wait' | 'bad'; text: string } | null

export function ConnectionForm({ app }: { app: AppInfo }) {
  const [key, setKey] = useState('')
  const [model, setModel] = useState(app.model)
  const [status, setStatus] = useState<Status>(null)
  useEffect(() => setModel(app.model), [app.model])
  const failed = (text: string) => setStatus({ tone: 'bad', text })

  async function save() {
    setStatus(null)
    if (model.trim() && model.trim() !== app.model) {
      const error = await attempt({ op: 'app.update', changes: { model: model.trim() } })
      if (error) return failed(error)
    }
    if (key.trim()) {
      const error = await attempt({ op: 'key.save', key: key.trim() })
      if (error) return failed(error)
      setKey('')
    }
    setStatus({ tone: 'ok', text: '저장했어요.' })
  }

  async function check() {
    setStatus({ tone: 'wait', text: '확인하는 중…' })
    const result = await window.companion.study!.request({ op: 'model.check' })
    if (!result.ok) return failed(result.error.userMessage)
    setStatus({ tone: result.data === 'ok' ? 'ok' : 'bad', text: CHECKS[result.data] })
  }

  async function clear() {
    const error = await attempt({ op: 'key.clear' })
    if (error) return failed(error)
    setStatus({ tone: 'ok', text: '키를 지웠어요.' })
  }

  return (
    <form onSubmit={(event) => { event.preventDefault(); void save() }}>
      <Group title="모델 연결">
        <SettingRow name="API 키" wide
          desc={app.hasKey ? '이 PC에 암호화해 저장돼 있어요. 바꿀 때만 새로 넣어 주세요.' : '키가 있어야 답을 만들 수 있어요. 이 PC에 암호화해 저장해요.'}>
          <Field type="password" value={key} placeholder={app.hasKey ? '새 키' : 'sk-…'} onChange={setKey} />
        </SettingRow>
        <SettingRow name="모델 ID" wide><Field value={model} onChange={setModel} /></SettingRow>
        <div className="srow connection">
          <div className="srow-name" role="status">{status && <StateText tone={status.tone}>{status.text}</StateText>}</div>
          <div className="srow-control">
            {app.hasKey && <Button kind="quiet" onClick={() => void clear()}>키 지우기</Button>}
            <Button disabled={!app.hasKey} onClick={() => void check()}>연결 확인</Button>
            <Button type="submit" kind="primary" disabled={!key.trim() && model.trim() === app.model}>저장</Button>
          </div>
        </div>
      </Group>
    </form>
  )
}

function Field({ type = 'text', value, placeholder, onChange }: {
  type?: 'text' | 'password'; value: string; placeholder?: string; onChange: (value: string) => void
}) {
  const row = useRow()
  return <input type={type} className="text wide" id={row?.control} aria-describedby={row?.described} autoComplete="off" spellCheck={false}
    value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} />
}
