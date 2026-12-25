/** 버튼. kind가 없으면 기본, primary는 한 화면에 하나, danger는 되돌릴 수 없는 일(채우는 것은 확인 창에서만). */
import type { ComponentPropsWithRef } from 'react'
import { Icon } from './Icon'
import type { IconName } from './icons'

export type ButtonKind = 'primary' | 'quiet' | 'danger'

export function Button({ kind, large, icon, className, children, ...rest }: ComponentPropsWithRef<'button'> & {
  kind?: ButtonKind; large?: boolean; icon?: IconName
}) {
  return (
    <button type="button" className={['btn', kind, large && 'large', className].filter(Boolean).join(' ')} {...rest}>
      {icon && <Icon name={icon} size={16} />}{children}
    </button>
  )
}

/** 아이콘만 있는 버튼. 이름은 낭독기와 도움말에 쓴다. */
export function IconButton({ icon, label, size = 20, className, ...rest }: ComponentPropsWithRef<'button'> & {
  icon: IconName; label: string; size?: number
}) {
  return (
    <button type="button" className={['icon-btn', className].filter(Boolean).join(' ')} aria-label={label} title={label} {...rest}>
      <Icon name={icon} size={size} />
    </button>
  )
}
