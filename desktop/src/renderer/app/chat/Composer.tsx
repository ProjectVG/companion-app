/** 입력칸: Enter 보내기, Shift+Enter 줄 바꿈, 한글 조합 중 Enter는 무시. */
import { useLayoutEffect, useRef, type KeyboardEvent } from 'react'

export function Composer({ draft, onDraft, onSend }: {
  draft: string
  onDraft: (value: string) => void
  onSend: (text: string) => void
}) {
  const field = useRef<HTMLTextAreaElement>(null)
  const empty = !draft.trim()

  useLayoutEffect(() => {
    const element = field.current!
    element.style.height = 'auto'
    // 테두리만큼 더해야 한 줄일 때 스크롤 막대가 생기지 않는다.
    element.style.height = `${element.scrollHeight + element.offsetHeight - element.clientHeight}px`
  }, [draft])

  function send() {
    if (empty) return
    onSend(draft)
    onDraft('')
    field.current?.focus()
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
    event.preventDefault()
    send()
  }

  return (
    <form className="composer" onSubmit={(event) => { event.preventDefault(); send() }}>
      <textarea ref={field} rows={1} value={draft} maxLength={4000} aria-label="메시지 입력" placeholder="메시지 입력"
        autoFocus onChange={(event) => onDraft(event.target.value)} onKeyDown={onKeyDown} />
      <button type="submit" className="primary" disabled={empty}>보내기</button>
    </form>
  )
}
