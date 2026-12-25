/** 칸의 머리, 머리 아래 안내 띠, 빈 화면, 불러오는 중. */
import type { ReactNode } from 'react'
import { IconButton } from './Button'
import { Icon } from './Icon'

/** 칸 머리(56px). column이면 제목을 내용과 같은 640px 기둥에 맞춘다. */
export function PaneHead({ title, sub, column, onBack, narrowBack, children }: {
  title: string
  sub?: string
  column?: boolean
  onBack?: () => void
  /** 뒤로 버튼을 좁은 창에서만 보인다. */
  narrowBack?: boolean
  children?: ReactNode
}) {
  return (
    <header className={`pane-head${column ? ' column' : ''}`}>
      <div>
        {onBack && <IconButton icon="chevron-left" label="뒤로" className={narrowBack ? 'narrow-only' : undefined} onClick={onBack} />}
        <h1>{title}</h1>
        {sub && <span className="sub">{sub}</span>}
        {children}
      </div>
    </header>
  )
}

/** 머리 아래 띠. 해결하는 버튼을 주요로, 마지막에 둔다. */
export function Strip({ tone, children, actions, testId }: {
  tone: 'error' | 'warn' | 'info'; children: ReactNode; actions?: ReactNode; testId?: string
}) {
  return (
    <div className="strip" data-tone={tone} role={tone === 'error' ? 'alert' : 'status'} data-testid={testId}>
      <Icon name={tone === 'info' ? 'info' : 'triangle-alert'} size={18} />
      <p>{children}</p>
      {actions && <div className="strip-actions">{actions}</div>}
    </div>
  )
}

export function Empty({ title, children, action, testId }: { title: string; children?: ReactNode; action?: ReactNode; testId?: string }) {
  return (
    <div className="empty-state" data-testid={testId}>
      <b>{title}</b>
      {children && <p>{children}</p>}
      {action}
    </div>
  )
}

/** 금방 끝나면 보이지 않게 0.3초 뒤에 나타난다(ui.css). */
export function Loading({ children = '불러오는 중…' }: { children?: ReactNode }) {
  return <p className="loading" role="status">{children}</p>
}
