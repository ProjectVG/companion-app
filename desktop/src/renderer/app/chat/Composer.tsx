/**
 * 입력칸: Enter 보내기, Shift+Enter 줄 바꿈, 한글 조합 중 Enter는 무시. 여러 줄(최대 6줄)로 늘어난다.
 * 사진을 붙여 넣으면 미리보기를 보인다. 사진 보내기는 아직 엔진에 없어(screens.md 2절) 글만 간다고 알린다.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type Ref } from 'react'
import { Icon } from '../../shared/ui/Icon'
import { useNames } from '../../shared/names'

interface Pasted { id: string; url: string; name: string }

export function Composer({ draft, onDraft, onSend, ref }: {
  draft: string
  onDraft: (value: string) => void
  onSend: (text: string) => void
  ref?: Ref<HTMLTextAreaElement>
}) {
  const field = useRef<HTMLTextAreaElement | null>(null)
  const [pasted, setPasted] = useState<Pasted[]>([])
  const { character } = useNames()
  const empty = !draft.trim()

  useLayoutEffect(() => {
    const element = field.current!
    element.style.height = 'auto'
    // 테두리만큼 더해야 한 줄일 때 스크롤 막대가 생기지 않는다.
    element.style.height = `${element.scrollHeight + element.offsetHeight - element.clientHeight}px`
  }, [draft])
  // 창을 닫을 때 미리보기 주소를 놓는다.
  const urls = useRef<string[]>([])
  useEffect(() => () => urls.current.forEach((url) => URL.revokeObjectURL(url)), [])

  function send() {
    if (empty) return
    onSend(draft)
    onDraft('')
    clearPasted()
    field.current?.focus()
  }

  function clearPasted() {
    pasted.forEach((item) => URL.revokeObjectURL(item.url))
    setPasted([])
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
    event.preventDefault()
    send()
  }

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const images = [...event.clipboardData.files].filter((file) => file.type.startsWith('image/'))
    if (images.length === 0) return
    event.preventDefault()
    const added = images.slice(0, 4 - pasted.length).map((file) => {
      const url = URL.createObjectURL(file)
      urls.current.push(url)
      return { id: crypto.randomUUID(), url, name: file.name || '붙여넣은 사진' }
    })
    setPasted((list) => [...list, ...added])
  }

  return (
    <form className="composer" onSubmit={(event) => { event.preventDefault(); send() }}>
      {pasted.length > 0 && (
        <div className="pasted" data-testid="pasted">
          <ul aria-label="붙여넣은 사진">
            {pasted.map((item) => (
              <li key={item.id}>
                <img src={item.url} alt={item.name} draggable={false} />
                <button type="button" aria-label={`${item.name} 빼기`}
                  onClick={() => { URL.revokeObjectURL(item.url); setPasted((list) => list.filter((other) => other.id !== item.id)) }}>
                  <Icon name="x" size={14} />
                </button>
              </li>
            ))}
          </ul>
          <p role="status">사진은 아직 {character}에게 보낼 수 없어요. 글만 보내져요.</p>
        </div>
      )}
      <div className="box">
        <textarea ref={(node) => {
          field.current = node
          if (typeof ref === 'function') ref(node)
          else if (ref) ref.current = node
        }} rows={1} value={draft} maxLength={4000} aria-label="메시지 입력" placeholder="메시지 입력"
          autoFocus onChange={(event) => onDraft(event.target.value)} onKeyDown={onKeyDown} onPaste={onPaste} />
        <button type="submit" className="send" disabled={empty} aria-label="보내기" title="보내기 (Enter)">
          <Icon name="arrow-up" size={18} />
        </button>
      </div>
      <p className="hint" aria-hidden="true">Enter 보내기 · Shift+Enter 줄 바꿈</p>
    </form>
  )
}
