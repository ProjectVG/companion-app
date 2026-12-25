/** 사람 한 줄: 사진, 이름, 한 줄 설명, 오른쪽 시각과 배지. onClick이 없으면 누를 수 없는 줄이다. */
import type { ComponentPropsWithRef, ReactNode } from 'react'

export function ListItem({ media, title, marks, time, sub, subTone, badge, trailing, current, className, ...rest }:
Omit<ComponentPropsWithRef<'button'>, 'title'> & {
  media: ReactNode
  title: string
  /** 이름 옆 작은 아이콘(고정, 알림 끔). */
  marks?: ReactNode
  time?: ReactNode
  sub?: ReactNode
  subTone?: 'accent' | 'bad'
  badge?: string
  trailing?: ReactNode
  current?: boolean
}) {
  const inside = (
    <>
      {media}
      <span className="item-text">
        <span className="top"><strong>{title}</strong>{marks}{time}</span>
        {(sub || badge) && (
          <span className="bottom"><span className="sub" data-tone={subTone}>{sub}</span>{badge && <span className="badge">{badge}</span>}</span>
        )}
      </span>
      {trailing}
    </>
  )
  const name = ['item', className].filter(Boolean).join(' ')
  return rest.onClick
    ? <button type="button" className={name} data-item aria-current={current ? 'true' : undefined} {...rest}>{inside}</button>
    : <div className={name}>{inside}</div>
}
