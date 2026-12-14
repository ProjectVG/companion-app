/** 지우기 확인 창. 처음 초점은 안전한 버튼, Esc로 닫는다. */
import { useEffect, useRef, type ReactNode } from 'react'

export function Confirm({ title, confirm, disabled, onCancel, onConfirm, children }: {
  title: string
  confirm: string
  disabled?: boolean
  onCancel: () => void
  onConfirm: () => void
  children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => dialog.current?.showModal(), [])
  return (
    <dialog ref={dialog} onCancel={onCancel} aria-label={title}>
      <h2>{title}</h2>
      {children}
      <div className="actions">
        <button type="button" autoFocus onClick={onCancel}>그만두기</button>
        <button type="button" className="danger" disabled={disabled} onClick={onConfirm}>{confirm}</button>
      </div>
    </dialog>
  )
}
