/** 눌러서 여는 메뉴. 화살표로 옮기고 Esc나 바깥 누르기로 닫으며, 닫으면 열었던 곳에 초점을 돌려준다. */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './Icon'
import type { IconName } from './icons'

export interface MenuItem { label: string; icon: IconName; danger?: boolean; onSelect: () => void }
/** 나타날 자리. end면 오른쪽 끝을 x에 맞춘다. */
export interface MenuAt { x: number; y: number; end?: boolean }

const EDGE = 8

/** 버튼 아래 오른쪽에 붙인다. */
export function below(element: Element): MenuAt {
  const box = element.getBoundingClientRect()
  return { x: box.right, y: box.bottom + 4, end: true }
}

/** 오른쪽 클릭한 자리. 키보드로 열면 좌표가 없어 그 요소의 왼쪽 아래에 둔다. */
export function atPointer(event: { clientX: number; clientY: number; currentTarget: Element }): MenuAt {
  const box = event.currentTarget.getBoundingClientRect()
  return { x: event.clientX || box.left + 40, y: event.clientY || box.bottom }
}

/** items의 null은 구분선. */
export function Menu({ items, at, onClose }: { items: (MenuItem | null)[]; at: MenuAt; onClose: () => void }) {
  const menu = useRef<HTMLDivElement>(null)
  const [opener] = useState(() => document.activeElement)
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null)

  useLayoutEffect(() => {
    const { offsetWidth, offsetHeight } = menu.current!
    const fit = (value: number, size: number, room: number) => Math.max(EDGE, Math.min(value, room - size - EDGE))
    setPlace({ left: fit(at.end ? at.x - offsetWidth : at.x, offsetWidth, innerWidth), top: fit(at.y, offsetHeight, innerHeight) })
    menu.current!.querySelector<HTMLElement>('[role=menuitem]')?.focus()
  }, [at])
  // 고른 항목이 다른 곳에 초점을 줬으면 빼앗지 않는다.
  useEffect(() => () => {
    if (document.activeElement === document.body && opener instanceof HTMLElement) opener.focus()
  }, [opener])

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === 'Escape' || event.key === 'Tab') {
      if (event.key === 'Escape') event.stopPropagation()
      return onClose()
    }
    const list = [...menu.current!.querySelectorAll<HTMLElement>('[role=menuitem]')]
    const now = list.indexOf(document.activeElement as HTMLElement)
    const next = { ArrowDown: (now + 1) % list.length, ArrowUp: (now - 1 + list.length) % list.length, Home: 0, End: list.length - 1 }[event.key]
    if (next === undefined) return
    event.preventDefault()
    list[next]!.focus()
  }

  return createPortal(
    <>
      <div className="menu-backdrop" onClick={onClose} onContextMenu={(event) => { event.preventDefault(); onClose() }} />
      <div className="menu" role="menu" ref={menu} style={place ?? { left: 0, top: 0, opacity: 0 }} onKeyDown={onKeyDown}>
        {items.map((item, index) => (item === null ? <hr key={index} /> : (
          <button key={item.label} type="button" role="menuitem" tabIndex={-1} data-danger={item.danger || undefined}
            onClick={() => { onClose(); item.onSelect() }}><Icon name={item.icon} size={16} />{item.label}</button>
        )))}
      </div>
    </>, document.body)
}
