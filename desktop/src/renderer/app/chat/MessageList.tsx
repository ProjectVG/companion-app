/** 대화 줄 목록(screens.md 2절). 바닥을 보고 있을 때만 새 말을 따라 내려간다. */
import { useLayoutEffect, useRef, type MouseEvent } from 'react'
import type { ChatMessage, OutgoingMessage, Row } from './timeline'

const dateFormat = new Intl.DateTimeFormat('ko-KR', { month: 'long', day: 'numeric', weekday: 'long' })
const timeFormat = new Intl.DateTimeFormat('ko-KR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const clock = (at: string) => timeFormat.format(new Date(at))
const BOTTOM_SLACK = 80

export function MessageList({ rows, hasMore, onOlder, onRetry, onMenu, highlight }: {
  rows: Row[]
  hasMore: boolean
  onOlder: () => void
  onRetry: (outgoing: OutgoingMessage) => void
  onMenu: (message: ChatMessage, event: MouseEvent) => void
  highlight: number | null
}) {
  const list = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  const height = useRef(0)
  const firstKey = useRef<string | undefined>(undefined)
  const oldest = rows.find((row) => row.kind === 'message')?.key

  useLayoutEffect(() => {
    const element = list.current!
    const prepended = firstKey.current !== undefined && oldest !== firstKey.current
    if (highlight !== null) {
      element.querySelector(`[data-seq="${highlight}"]`)?.scrollIntoView({ block: 'center' })
    } else if (atBottom.current) {
      element.scrollTop = element.scrollHeight
    } else if (prepended) {
      // 위에 옛 말을 붙여도 보던 자리를 지킨다.
      element.scrollTop += element.scrollHeight - height.current
    }
    firstKey.current = oldest
    height.current = element.scrollHeight
  }, [rows, highlight, oldest])

  function onScroll() {
    const element = list.current!
    atBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < BOTTOM_SLACK
    if (element.scrollTop === 0 && hasMore) onOlder()
  }

  return (
    <div className="messages" ref={list} onScroll={onScroll} tabIndex={0} aria-label="서하와 나눈 메시지">
      {hasMore && <button type="button" className="quiet older" onClick={onOlder}>이전 메시지 보기</button>}
      {rows.map((row) => {
        if (row.kind === 'date') {
          return <div key={row.key} className="date">{dateFormat.format(new Date(row.at))}</div>
        }
        if (row.kind === 'typing') {
          return (
            <div key={row.key} className={`line seoha${row.first ? ' first' : ''}`}>
              <span className="face" aria-hidden="true">{row.first ? '서' : ''}</span>
              <div className="bubble typing" role="status" data-testid="typing">쓰는 중</div>
            </div>
          )
        }
        if (row.kind === 'outgoing') {
          return (
            <div key={row.key} className={`line you${row.first ? ' first' : ''}`}>
              {row.outgoing.failed && (
                <button type="button" className="quiet failed" onClick={() => onRetry(row.outgoing)}>
                  <span className="dot" aria-hidden="true" />보내지 못했어요 · 다시 보내기
                </button>
              )}
              <div className={`bubble${row.outgoing.failed ? '' : ' sending'}`}>{row.outgoing.text}</div>
            </div>
          )
        }
        const { message } = row
        const you = message.from === 'you'
        return (
          <div key={row.key} data-seq={message.seq}
            className={`line ${message.from}${row.first ? ' first' : ''}${highlight === message.seq ? ' found' : ''}`}>
            {!you && <span className="face" aria-hidden="true">{row.first ? '서' : ''}</span>}
            {you && (
              <span className="meta">
                {message.unread && <span className="unread" aria-label="서하가 아직 안 읽음" data-testid="unread">1</span>}
                {row.last && <time dateTime={message.at}>{clock(message.at)}</time>}
              </span>
            )}
            <div className={`bubble${message.redacted ? ' removed' : ''}`} onContextMenu={(event) => onMenu(message, event)}>
              {message.redacted ? '지운 메시지' : message.text}
            </div>
            {!you && row.last && <span className="meta"><time dateTime={message.at}>{clock(message.at)}</time></span>}
          </div>
        )
      })}
    </div>
  )
}
