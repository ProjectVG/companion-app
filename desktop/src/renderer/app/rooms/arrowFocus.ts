/** 위아래 화살표로 목록의 다음 항목에 초점을 옮긴다. */
export function arrowFocus(event: { key: string; preventDefault(): void; currentTarget: HTMLElement }): void {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  event.preventDefault()
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-item]')]
  const index = items.indexOf(document.activeElement as HTMLElement)
  items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
}
