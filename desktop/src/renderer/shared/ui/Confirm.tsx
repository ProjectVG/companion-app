/** 확인 창. 되돌릴 수 없는 일(danger)이면 처음 초점은 취소, 아니면 확인에 둔다. Esc로 닫는다. */
import { useEffect, useRef, type ReactNode } from 'react'
import { Button } from './Button'

export function Confirm({ title, confirm, kind = 'danger', disabled, onCancel, onConfirm, children }: {
  title: string
  confirm: string
  kind?: 'danger' | 'primary'
  disabled?: boolean
  onCancel: () => void
  onConfirm: () => void
  children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (!dialog.current!.open) dialog.current!.showModal()
    // 그냥 열면 내용의 첫 입력칸에 초점이 간다.
    dialog.current!.querySelector<HTMLElement>('[data-first]')?.focus()
  }, [])
  return (
    <dialog ref={dialog} className="confirm" onCancel={onCancel} aria-label={title}>
      <h2>{title}</h2>
      {children}
      <div className="actions">
        <Button large data-first={kind === 'danger' || undefined} onClick={onCancel}>취소</Button>
        <Button large kind="primary" className={kind === 'danger' ? 'fill-danger' : undefined} data-first={kind === 'primary' || undefined}
          disabled={disabled} onClick={onConfirm}>{confirm}</Button>
      </div>
    </dialog>
  )
}
