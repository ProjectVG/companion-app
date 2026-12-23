/** 이름 입력칸. Enter나 포커스를 잃을 때 저장하고, 실패하면 이전 이름으로 되돌리고 이유를 보인다. */
import { useEffect, useState } from 'react'
import type { AppError } from '../../../shared/ipc'
import { CHARACTER_NAME_MAX } from '../../../shared/names'

export function nameError(error?: AppError, max = CHARACTER_NAME_MAX): string {
  if (error?.detail === 'name_conflict') return '주변 사람 이름과 같아요. 다른 이름으로 해 주세요.'
  if (!error || error.detail === 'invalid_value') return `한글·영문·숫자로 ${max}자까지 쓸 수 있어요.`
  return error.userMessage
}

export function NameField({ label, value, disabled, validate, invalid, save }: {
  label: string
  value: string
  disabled?: boolean
  /** 정리한 이름. 규칙에 어긋나면 null. */
  validate: (value: string) => string | null
  invalid: string
  /** null은 기본 이름. 실패하면 이유를 돌려준다. */
  save: (name: string | null) => Promise<string | null>
}) {
  const [draft, setDraft] = useState(value)
  const [error, setError] = useState('')
  useEffect(() => setDraft(value), [value])

  async function submit(name: string | null) {
    const problem = await save(name)
    setError(problem ?? '')
    if (problem) setDraft(value)
  }

  function commit() {
    if (draft === value) return
    const name = validate(draft)
    if (!name) {
      setError(invalid)
      return setDraft(value)
    }
    setDraft(name)
    if (name !== value) void submit(name)
  }

  return (
    <div>
      <div className="row name-field">
        <label>{label}
          <input value={draft} disabled={disabled} onChange={(event) => setDraft(event.target.value)} onBlur={commit}
            // 한글 조합 중의 Enter는 저장이 아니다.
            onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur() }} />
        </label>
        <button type="button" className="quiet" disabled={disabled} aria-label={`${label} 기본값으로`}
          onClick={() => void submit(null)}>기본값으로</button>
      </div>
      {error && <p className="note" role="alert">{error}</p>}
    </div>
  )
}
