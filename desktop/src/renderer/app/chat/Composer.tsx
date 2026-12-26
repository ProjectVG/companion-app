/**
 * 입력칸: Enter 보내기, Shift+Enter 줄 바꿈, 한글 조합 중 Enter는 무시. 여러 줄(최대 6줄)로 늘어난다.
 * 사진은 단추, 붙여넣기, 끌어다 놓기(ChatScreen)로 고르고 보내기 전에 하나씩 뺄 수 있다.
 */
import { useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type Ref } from 'react'
import { PHOTO_ACCEPT } from '../../../shared/photo'
import { Icon } from '../../shared/ui/Icon'
import type { PhotoStage } from './usePhotoStage'

/** 첫 사진을 보내기 전에 한 번 알린다. 보낸 뒤에는 이 PC에서 다시 보이지 않는다. */
const NOTICE_SEEN = 'photo-transfer-notice'

export function Composer({ draft, onDraft, onSend, stage, ref }: {
  draft: string
  onDraft: (value: string) => void
  onSend: (text: string) => void
  stage: PhotoStage
  ref?: Ref<HTMLTextAreaElement>
}) {
  const field = useRef<HTMLTextAreaElement | null>(null)
  const chooser = useRef<HTMLInputElement>(null)
  const [noticed, setNoticed] = useState(() => localStorage.getItem(NOTICE_SEEN) === '1')
  const { photos } = stage
  // 사진을 읽는 동안에는 보내지 않는다. 고른 것이 빠진 채 가지 않게 한다.
  const empty = stage.preparing || (!draft.trim() && photos.length === 0)

  useLayoutEffect(() => {
    const element = field.current!
    element.style.height = 'auto'
    // 테두리만큼 더해야 한 줄일 때 스크롤 막대가 생기지 않는다.
    element.style.height = `${element.scrollHeight + element.offsetHeight - element.clientHeight}px`
  }, [draft])

  function send() {
    if (empty) return
    if (photos.length > 0 && !noticed) {
      localStorage.setItem(NOTICE_SEEN, '1')
      setNoticed(true)
    }
    onSend(draft.trim() ? draft : '')
    onDraft('')
    field.current?.focus()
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
    void stage.add(images)
  }

  return (
    <form className="composer" onSubmit={(event) => { event.preventDefault(); send() }}>
      {(photos.length > 0 || stage.preparing || stage.problem) && (
        <div className="pasted" data-testid="pasted">
          {photos.length > 0 && (
            <ul aria-label="보낼 사진">
              {photos.map((photo, index) => (
                <li key={photo.id}>
                  <img src={photo.url} alt={`보낼 사진 ${index + 1}: ${photo.name}`} draggable={false} />
                  <button type="button" aria-label={`사진 ${index + 1} 빼기`} onClick={() => stage.remove(photo.id)}>
                    <Icon name="x" size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {photos.length > 0 && !noticed && <p data-testid="photo-notice">사진은 OpenAI로 전송돼요.</p>}
          <p role="status">{stage.problem || (stage.preparing ? '사진을 준비하는 중…' : '')}</p>
        </div>
      )}
      <div className="box">
        <input ref={chooser} type="file" accept={PHOTO_ACCEPT} multiple hidden data-testid="photo-input"
          onChange={(event) => {
            void stage.add([...event.target.files ?? []])
            event.target.value = ''
            field.current?.focus()
          }} />
        {/* 꺼진 상태에서도 누르면 이유를 말해야 해서 disabled 대신 aria-disabled를 쓴다. */}
        <button type="button" className="attach" aria-disabled={!stage.available} aria-label="사진 보내기"
          title={stage.available ? '사진 보내기' : 'AI를 연결하면 사진을 보낼 수 있어요.'}
          onClick={() => (stage.available ? chooser.current!.click() : stage.explain())}>
          <Icon name="image" size={18} />
        </button>
        <textarea ref={(node) => {
          field.current = node
          if (typeof ref === 'function') ref(node)
          else if (ref) ref.current = node
        }} rows={1} value={draft} maxLength={4000} aria-label="메시지 입력" placeholder="메시지 입력"
          autoFocus onChange={(event) => onDraft(event.target.value)} onKeyDown={onKeyDown} onPaste={onPaste} />
        <button type="submit" className="send" disabled={empty} aria-label="전송" title="전송 (Enter), 줄 바꿈 (Shift+Enter)">
          <Icon name="arrow-up" size={18} />
        </button>
      </div>
    </form>
  )
}
