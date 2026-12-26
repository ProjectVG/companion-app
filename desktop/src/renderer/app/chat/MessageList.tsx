/**
 * 대화 줄 목록(screens.md 2절). 보이는 줄만 그리는 가상 목록이다(build-and-test: 메시지 1만 개).
 * 바닥을 보고 있을 때만 새 말을 따라 내려가고, 위에 옛 말을 붙여도 보던 자리를 지킨다(anchorTo: 'end').
 */
import { useVirtualizer } from '@tanstack/react-virtual'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type MouseEvent, type ReactNode } from 'react'
import type { PackPhoto } from '../../../shared/ipc'
import { chatPhotoUrl } from '../../../shared/photo'
import { Avatar } from '../../shared/ui/Avatar'
import { Button } from '../../shared/ui/Button'
import { Icon } from '../../shared/ui/Icon'
import { isPlaceholder } from '../placeholder'
import { dateLabel } from './dateLabel'
import type { ChatMessage, OutgoingMessage, Row } from './timeline'
import { josa } from '../../../shared/names'
import { useNames } from '../../shared/names'

const timeFormat = new Intl.DateTimeFormat('ko-KR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const clock = (at: string) => timeFormat.format(new Date(at))
const BOTTOM_SLACK = 80
const ROW_ESTIMATE = 48
/** 끝의 몇 줄만 나타나는 움직임을 준다. 스크롤해 다시 그리는 옛 줄은 움직이지 않는다. */
const ANIMATED_TAIL = 4

export function MessageList({ rows, hasMore, onOlder, onRetry, onMenu, highlight, onToggle, photos, onPhoto, onCallBack, profile, intro, active, characterId }: {
  characterId: string
  /** 지금 보이는 방인지. */
  active: boolean
  onCallBack: () => void
  rows: Row[]
  hasMore: boolean
  onOlder: () => void
  onRetry: (outgoing: OutgoingMessage) => void
  onMenu: (message: ChatMessage, event: MouseEvent) => void
  highlight: number | null
  onToggle: (key: string) => void
  photos: Record<string, PackPhoto>
  /** 크게 보기. 팩 사진은 팩의 id, 보낸 사진은 그 사진의 id. */
  onPhoto: (photoId: string) => void
  profile: string | null
  /** 지난 말을 모두 불러왔을 때 맨 위에 두는 대화 시작 안내. */
  intro: ReactNode
}) {
  const list = useRef<HTMLDivElement>(null)
  const sizer = useRef<HTMLDivElement>(null)
  const started = useRef(false)
  // 함수가 바뀌면 전체 높이를 다시 계산하므로(1만 줄) 줄이 바뀔 때만 새로 만든다.
  const getItemKey = useCallback((index: number) => rows[index]!.key, [rows])
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => list.current,
    getItemKey,
    estimateSize: () => ROW_ESTIMATE,
    scrollMargin: sizer.current?.offsetTop ?? 0,
    anchorTo: 'end',
    followOnAppend: true,
    scrollEndThreshold: BOTTOM_SLACK,
    overscan: 8,
    // 다른 화면을 보는 동안에는 높이가 0으로 재진다. 그 값은 쓰지 않는다.
    measureElement: (element) => (element as HTMLElement).offsetHeight || ROW_ESTIMATE,
  })

  useLayoutEffect(() => {
    if (started.current || rows.length === 0) return
    started.current = true
    virtualizer.scrollToEnd()
  }, [rows.length, virtualizer])

  useLayoutEffect(() => {
    if (highlight === null) return
    const index = rows.findIndex((row) => row.kind === 'message' && row.message.seq === highlight)
    if (index < 0) return
    pinned.current = false
    virtualizer.scrollToIndex(index, { align: 'center' })
  }, [highlight, rows.length]) // eslint-disable-line react-hooks/exhaustive-deps -- 고를 때 한 번만 옮긴다.

  // 다른 방을 보는 동안 온 말은 높이를 어림해 따라가서 끝에 못 미칠 수 있다. 끝을 보던 방은 돌아오면 끝으로 간다.
  const atEnd = useRef(true)
  // 끝에 붙어 있는지. 사용자가 위로 밀면 조금만 밀어도 떨어진다. 글의 높이가 바뀐 것만으로는 떨어지지 않는다.
  const pinned = useRef(true)
  const seen = useRef({ top: 0, height: 0 })
  useLayoutEffect(() => { if (atEnd.current && highlight === null) pinned.current = true }, [rows.length]) // eslint-disable-line react-hooks/exhaustive-deps -- 말이 늘 때만 본다.
  useLayoutEffect(() => {
    if (!active || !atEnd.current || highlight !== null) return
    const frame = requestAnimationFrame(() => virtualizer.scrollToEnd())
    return () => cancelAnimationFrame(frame)
  }, [active]) // eslint-disable-line react-hooks/exhaustive-deps -- 방이 보이게 될 때만 옮긴다.

  // 위에 안내 띠가 뜨거나 입력칸이 자라 높이가 줄어도, 끝을 보고 있었으면 마지막 말이 가려지지 않게 한다.
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      // 목록이 사라지는 순간에도 한 번 불린다. 그때 ref는 이미 비어 있다.
      const element = list.current
      if (element && atEnd.current && started.current) element.scrollTop = element.scrollHeight
    })
    observer.observe(list.current!)
    return () => observer.disconnect()
  }, [])

  // 새 말은 높이를 어림해 따라간 뒤 실제 높이로 바뀐다. 끝에 붙어 있었으면 바뀐 끝까지 다시 간다.
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      const element = list.current
      if (element && element.clientHeight > 0 && pinned.current && started.current) element.scrollTop = element.scrollHeight
    })
    observer.observe(sizer.current!)
    return () => observer.disconnect()
  }, [])

  const { character } = useNames()
  // 캐릭터가 읽은 마지막 내 말에만 "읽음"을 붙인다(카카오톡처럼 끝의 하나).
  const readKey = useMemo(() => {
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const row = rows[index]!
      if (row.kind === 'message' && row.message.from === 'you') return row.message.unread ? null : row.key
      if (row.kind === 'outgoing') return null
    }
    return null
  }, [rows])

  function onScroll() {
    const { scrollTop, scrollHeight, clientHeight } = list.current!
    const gap = scrollHeight - scrollTop - clientHeight
    if (active) {
      atEnd.current = gap <= BOTTOM_SLACK
      if (gap <= 1) pinned.current = true
      else if (scrollTop < seen.current.top && scrollHeight === seen.current.height) pinned.current = false
    }
    seen.current = { top: scrollTop, height: scrollHeight }
    if (scrollTop === 0 && hasMore) onOlder()
  }

  return (
    <div className="messages" ref={list} onScroll={onScroll} tabIndex={0} aria-label={`${josa(character, '과/와')} 나눈 메시지`}>
      {hasMore && <button type="button" className="quiet older" onClick={onOlder}>이전 메시지 보기</button>}
      {!hasMore && intro}
      <div className="thread" ref={sizer} style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((item) => (
          <div key={item.key} data-index={item.index} ref={virtualizer.measureElement} className="row-slot"
            style={{ transform: `translateY(${item.start - virtualizer.options.scrollMargin}px)` }}>
            <Line row={rows[item.index]!} fresh={item.index >= rows.length - ANIMATED_TAIL} highlight={highlight}
              onRetry={onRetry} onMenu={onMenu} onToggle={onToggle} photos={photos} onPhoto={onPhoto} onCallBack={onCallBack}
              profile={profile} read={rows[item.index]!.key === readKey} characterId={characterId} />
          </div>
        ))}
      </div>
    </div>
  )
}

/** 크기를 고정해 그림을 읽는 동안 목록이 튀지 않게 한다. */
function Photo({ photo, onOpen }: { photo: PackPhoto | undefined; onOpen: () => void }) {
  if (!photo) return <div className="bubble removed">사진을 불러올 수 없어요</div>
  return (
    <button type="button" className="photo" data-testid="photo" onClick={onOpen} title="크게 보기">
      {isPlaceholder(photo.desc)
        ? <span className="holder" role="img" aria-label={photo.desc}><Icon name="image" size={32} /></span>
        : <img src={photo.url} alt={photo.desc} draggable={false} />}
    </button>
  )
}

/** 사용자가 보낸 사진. 화면 낭독기는 설명이 생기면 설명을 읽는다. */
function Sent({ images, characterId, onOpen, onMenu }: {
  images: NonNullable<ChatMessage['images']>
  characterId: string
  onOpen: (photoId: string) => void
  onMenu: (event: MouseEvent) => void
}) {
  return (
    <div className={`sent${images.length > 1 ? ' many' : ''}`} data-testid="sent-photos">
      {images.map((image, index) => (
        <button key={image.id} type="button" className="photo" onClick={() => onOpen(image.id)} onContextMenu={onMenu}
          title="크게 보기">
          <img src={chatPhotoUrl(characterId, image.id)} draggable={false}
            alt={image.description ?? (images.length > 1 ? `보낸 사진 ${index + 1}/${images.length}` : '보낸 사진')} />
        </button>
      ))}
    </div>
  )
}

function Line({ row, fresh, highlight, onRetry, onMenu, onToggle, photos, onPhoto, onCallBack, profile, read, characterId }: {
  characterId: string
  onCallBack: () => void
  profile: string | null
  read: boolean
  photos: Record<string, PackPhoto>
  onPhoto: (photoId: string) => void
  row: Row
  fresh: boolean
  highlight: number | null
  onRetry: (outgoing: OutgoingMessage) => void
  onMenu: (message: ChatMessage, event: MouseEvent) => void
  onToggle: (key: string) => void
}) {
  const { character } = useNames()
  if (row.kind === 'bundle') {
    return (
      <div className="bundle">
        <button type="button" className="quiet" aria-expanded={row.open} data-testid="visit-bundle"
          onClick={() => onToggle(row.key)}>
          {row.place === 'home' ? `${character}네에서` : '가게에서'} · {clock(row.at)} · {row.open ? '접기' : '펼치기'}
        </button>
      </div>
    )
  }
  if (row.kind === 'date') return <div className="date"><span>{dateLabel(row.at)}</span></div>
  const still = fresh ? '' : ' still'
  if (row.kind === 'call') {
    const { call } = row
    const kind = call.video ? '영상 통화' : '음성 통화'
    const text = call.status === 'missed' ? '부재중 전화' : call.status === 'declined' ? '거절한 전화'
      : call.status === 'active' ? `${kind} 중`
        : `${kind} · ${Math.floor(call.durationS / 60)}분 ${call.durationS % 60}초`
    return (
      <div className="call-record" data-testid="call-record" data-status={call.status}>
        <span><Icon name={call.status === 'missed' ? 'phone-missed' : call.video ? 'video' : 'phone'} size={14} />
          {text} · <time dateTime={call.at}>{clock(call.at)}</time></span>
        {row.count > 0 && (
          <button type="button" className="quiet" aria-expanded={row.open} onClick={() => onToggle(call.sessionId)}>
            {row.open ? '대화 접기' : `대화 ${row.count}개 보기`}
          </button>
        )}
        {call.status === 'missed' && <button type="button" className="quiet" onClick={onCallBack}>다시 걸기</button>}
      </div>
    )
  }
  if (row.kind === 'typing') {
    return (
      <div className={`line seoha${row.first ? ' first' : ''}`}>
        <span className="face">{row.first && <Avatar src={profile} size={32} />}</span>
        <div className="bubble typing" role="status" data-testid="typing">
          <span className="dots" aria-hidden="true"><i /><i /><i /></span>
          <span className="visually-hidden">{josa(character, '이/가')} 입력 중</span>
        </div>
      </div>
    )
  }
  if (row.kind === 'outgoing') {
    return (
      <div className={`line you${row.first ? ' first' : ''}`}>
        {row.outgoing.failed && (
          <span className="failed">
            <span role="status">전송 실패</span>
            <Button onClick={() => onRetry(row.outgoing)}>다시 전송</Button>
          </span>
        )}
        <div className="outbox">
          {row.outgoing.photos && (
            <div className={`sent${row.outgoing.photos.length > 1 ? ' many' : ''}${row.outgoing.failed ? '' : ' sending'}`}>
              {row.outgoing.photos.map((photo) => (
                <span key={photo.id} className="photo"><img src={photo.url} alt="보내는 사진" draggable={false} /></span>
              ))}
            </div>
          )}
          {row.outgoing.text && (
            <div className={`bubble${still}${row.outgoing.failed ? '' : ' sending'}`}>{row.outgoing.text}</div>
          )}
        </div>
      </div>
    )
  }
  const { message } = row
  const you = message.from === 'you'
  return (
    <div data-seq={message.seq}
      className={`line ${message.from}${row.first ? ' first' : ''}${highlight === message.seq ? ' found' : ''}`}>
      {!you && <span className="face">{row.first && <Avatar src={profile} size={32} />}</span>}
      {you && (
        <span className="meta">
          {message.unread && <span className="unread" aria-label={`${josa(character, '이/가')} 아직 안 읽음`} data-testid="unread">1</span>}
          {read && <span className="read" data-testid="read">읽음</span>}
          {row.last && <time dateTime={message.at}>{clock(message.at)}</time>}
        </span>
      )}
      {message.images ? (
        <Sent images={message.images} characterId={characterId} onOpen={onPhoto}
          onMenu={(event) => onMenu(message, event)} />
      ) : message.photoId ? (
        <Photo photo={photos[message.photoId]} onOpen={() => onPhoto(message.photoId!)} />
      ) : (
        <div className={`bubble${still}${message.redacted ? ' removed' : ''}`}
          // 키보드로도 메뉴(Shift+F10·메뉴 키)를 열 수 있어야 한다.
          tabIndex={message.redacted ? undefined : 0} onContextMenu={(event) => onMenu(message, event)}>
          {message.redacted ? '삭제된 메시지' : message.text}
        </div>
      )}
      {!you && row.last && <span className="meta"><time dateTime={message.at}>{clock(message.at)}</time></span>}
    </div>
  )
}
