/** 이름 줄. Enter나 포커스를 잃을 때 저장하고, 실패하면 이전 이름으로 되돌리고 이유를 보인다. */
import type { AppError } from '../../../shared/ipc'
import { CHARACTER_NAME_MAX } from '../../../shared/names'
import { Button } from '../../shared/ui/Button'
import { TextInput } from '../../shared/ui/controls'
import { SettingRow } from '../../shared/ui/Rows'

export function nameError(error?: AppError, max = CHARACTER_NAME_MAX): string {
  if (error?.detail === 'name_conflict') return '다른 등장인물이 사용 중인 이름이에요. 다른 이름을 입력해 주세요.'
  if (!error || error.detail === 'invalid_value') return `한글·영문·숫자로 ${max}자까지 입력할 수 있어요.`
  return error.userMessage
}

export function NameField({ label, desc, value, disabled, validate, invalid, save: store }: {
  label: string
  desc?: string
  value: string
  disabled?: boolean
  /** 정리한 이름. 규칙에 어긋나면 null. */
  validate: (value: string) => string | null
  invalid: string
  /** null은 기본 이름. 실패하면 이유를 돌려준다. */
  save: (name: string | null) => Promise<string | null>
}) {
  return (
    <SettingRow name={label} desc={desc} wide off={disabled}>
      {(save) => (
        <>
          <Button kind="quiet" disabled={disabled} aria-label={`${label} 기본값 복원`} onClick={() => void save(store(null))}>기본값 복원</Button>
          <TextInput value={value} disabled={disabled} save={save} commit={async (draft) => {
            const name = validate(draft)
            return name ? store(name) : invalid
          }} />
        </>
      )}
    </SettingRow>
  )
}
