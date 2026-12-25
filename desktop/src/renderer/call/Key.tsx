/** 통화 창과 벨 창의 둥근 버튼. 아이콘 아래에 이름을 늘 보인다. */
import { Icon } from '../shared/ui/Icon'
import type { IconName } from '../shared/ui/icons'

export function Key({ icon, text, label = text, kind, pressed, expanded, onClick }: {
  icon: IconName
  text: string
  /** 눌린 상태에 따라 글이 바뀌는 버튼의 바뀌지 않는 이름. */
  label?: string
  kind?: 'end' | 'yes'
  pressed?: boolean
  expanded?: boolean
  onClick: () => void
}) {
  return (
    <button type="button" className={`key${kind ? ` ${kind}` : ''}`} aria-label={label} aria-pressed={pressed} aria-expanded={expanded} onClick={onClick}>
      <span><Icon name={icon} size={24} /></span>{text}
    </button>
  )
}
