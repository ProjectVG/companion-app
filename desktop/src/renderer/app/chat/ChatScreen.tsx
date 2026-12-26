/** 메시지 화면(screens.md 2절): 지난 말, 읽음, 쓰는 중, 보내기 실패, 답 실패 안내, 찾기와 날짜 이동. */
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import type { EngineEvent, SearchHit } from '../../../shared/engine-types'
import type { MainState } from '../../../shared/ipc'
import { chatPhotoUrl } from '../../../shared/photo'
import { characterOf, PRIMARY_ROOM, type Room } from '../../../shared/rooms'
import { Button, IconButton } from '../../shared/ui/Button'
import { Confirm } from '../../shared/ui/Confirm'
import { atPointer, Menu, type MenuAt } from '../../shared/ui/Menu'
import { Strip } from '../../shared/ui/Pane'
import { josa } from '../../../shared/names'
import { useNames } from '../../shared/names'
import { statusText } from '../profile'
import { Composer } from './Composer'
import { usePhotoStage } from './usePhotoStage'
import { Intro } from './Intro'
import { MessageList } from './MessageList'
import { PhotoViewer } from './PhotoViewer'
import { buildRows, day, mergeEvents, toCalls, toMessages, turnStatus, type ChatMessage, type OutgoingMessage } from './timeline'
import { useReveal } from './useReveal'

const PAGE = 100

/** 원인을 알려 줄 수 있는 시작 실패(E13). 나머지는 "(이름)을 부르지 못했어요". 새 버전이 필요한 것 말고는 다시 시도. */
const ENGINE_FAILURES: Record<string, string> = {
  schema_too_new: '최신 버전의 앱에서 만든 데이터예요. 앱을 업데이트해 주세요.',
  migration_failed: '이전 대화를 변환하지 못했어요. 기존 대화는 그대로 보관돼 있어요.',
}

const FAILURES: Record<string, string> = {
  missing_api_key: 'API 키가 없어요. 설정에서 입력해 주세요.',
  quota_exceeded: 'API 사용 한도를 초과했어요. OpenAI 계정을 확인해 주세요.',
  daily_call_limit_reached: '일일 AI 요청 한도에 도달했어요. 내일 다시 대화할 수 있어요.',
  rate_limited: '요청이 많아 답장이 지연되고 있어요. 자동으로 다시 시도해요.',
  network: '인터넷에 연결할 수 없어요. 연결되면 자동으로 다시 시도해요.',
  storage_full: '저장 공간이 부족해요. 여유 공간을 확보한 후 다시 시도해 주세요.',
  model_unavailable: 'AI 모델에 연결되지 않았어요. AI 연결 설정을 확인해 주세요.',
  image_rejected: 'AI가 사진을 받지 못했어요. 글은 그대로 보낼 수 있어요.',
  image_unsupported: '지금 연결한 AI는 사진을 볼 수 없어요. 글은 그대로 보낼 수 있어요.',
}

const NO_PHOTOS: MainState['pack']['photos'] = {}

/** 방마다 하나씩 띄워 두어, 방을 바꿔도 보내는 중인 말과 스크롤 자리가 남는다. */
export function ChatScreen({ state, room, active, find, profile, jump, onMemory, onSettings, onCallBack }: {
  room: Room
  /** 지금 화면에 보이는 방. 아니면 단축키를 듣지 않고 초점을 가져오지 않는다. */
  active: boolean
  /** 방 메뉴의 "찾기"를 누를 때마다 늘어난다. */
  find: number
  onCallBack: () => void
  profile: string | null
  state: MainState
  /** 날짜별 기록이나 통화 기록에서 고른 곳. */
  jump: { date: string } | { seq: number; at: string } | null
  onMemory: (seq: number) => void
  onSettings: () => void
}) {
  const conv = window.companion.conv!
  const roomId = room.id
  const epoch = room.conversation.sessionEpoch
  const [events, setEvents] = useState<EngineEvent[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [liveAfter, setLiveAfter] = useState<number | null>(null)
  const [outgoing, setOutgoing] = useState<OutgoingMessage[]>([])
  const [draft, setDraft] = useState('')
  const [notice, setNotice] = useState('')
  const [highlight, setHighlight] = useState<number | null>(null)
  const [searching, setSearching] = useState(false)
  const [menu, setMenu] = useState<{ message: ChatMessage; at: MenuAt } | null>(null)
  const [removing, setRemoving] = useState<ChatMessage | null>(null)
  const composer = useRef<HTMLTextAreaElement>(null)
  const [openBundles, setOpenBundles] = useState<ReadonlySet<string>>(new Set())
  const loadingOlder = useRef(false)
  const stage = usePhotoStage(state.app.photos)
  const eventsNow = useRef(events)
  eventsNow.current = events

  useEffect(() => conv.onEvents((fresh, from) => {
    if (from === roomId) setEvents((previous) => mergeEvents(previous, fresh))
  }), [conv, roomId])

  // 연결될 때와 엔진 세션이 바뀔 때(재시작, 전체 삭제) 처음부터 다시 읽는다.
  useEffect(() => {
    if (!epoch) return
    setEvents([])
    setLiveAfter(null)
    void conv.page(roomId, PAGE).then((result) => {
      if (!result.ok) return setNotice(result.error.userMessage)
      setEvents((previous) => mergeEvents(previous, result.data.events))
      setHasMore(result.data.has_more)
      setLiveAfter(result.data.events.reduce((max, event) => Math.max(max, event.seq), 0))
    })
  }, [conv, roomId, epoch])

  useEffect(() => {
    void conv.draft(roomId).then((result) => result.ok && setDraft(result.data))
  }, [conv, roomId])
  useEffect(() => {
    if (active) composer.current?.focus()
    else setMenu(null)
  }, [active])
  const found = useRef(find)
  useEffect(() => {
    if (find !== found.current) setSearching(true)
    found.current = find
  }, [find])

  const changeDraft = useCallback((value: string) => {
    setDraft(value)
    void conv.draft(roomId, value)
  }, [conv, roomId])

  const messages = useMemo(() => toMessages(events), [events])
  const status = useMemo(() => turnStatus(events), [events])
  // 통화의 말은 귀로 들은 것이라 쓰는 척하며 풀지 않는다.
  const written = useMemo(() => messages.filter((message) => !message.call), [messages])
  const { visible: revealed, revealing } = useReveal(written, liveAfter !== null, liveAfter ?? 0)
  const visible = useMemo(() => [...revealed, ...messages.filter((message) => message.call)]
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.seq - b.seq), [revealed, messages])
  const calls = useMemo(() => toCalls(events), [events])
  const accepted = useMemo(() => new Set(events.map((event) => event.message_id)), [events])
  const pending = outgoing.filter((entry) => !accepted.has(entry.id))
  // 접수가 확인된 말은 버린다. 남겨 두면 지우기·전체 삭제 뒤에 '보내는 중'으로 다시 나타난다.
  useEffect(() => {
    setOutgoing((list) => {
      if (!list.some((entry) => accepted.has(entry.id))) return list
      // 접수된 사진은 저장된 파일로 보이므로 미리보기 주소를 놓는다.
      for (const entry of list) {
        if (accepted.has(entry.id)) entry.photos?.forEach((photo) => URL.revokeObjectURL(photo.url))
      }
      return list.filter((entry) => !accepted.has(entry.id))
    })
  }, [accepted])
  const rows = useMemo(() => buildRows(visible, pending, status.running || revealing, openBundles, calls),
    [visible, pending.length, pending.map((entry) => entry.failed).join(), status.running, revealing, openBundles, calls]) // eslint-disable-line react-hooks/exhaustive-deps
  // 찾기로 온 말이 접힌 묶음(방문·통화) 안에 있으면 연다.
  useEffect(() => {
    if (highlight === null) return
    for (const row of rows) {
      if ((row.kind !== 'bundle' && row.kind !== 'call') || row.open || !row.seqs.includes(highlight)) continue
      const key = row.kind === 'call' ? row.call.sessionId : row.key
      setOpenBundles((open) => new Set(open).add(key))
      return
    }
  }, [highlight, rows])
  const toggleBundle = useCallback((key: string) => setOpenBundles((open) => {
    const next = new Set(open)
    if (!next.delete(key)) next.add(key)
    return next
  }), [])
  const lastSeoha = [...visible].reverse().find((message) => message.from === 'seoha')
  const [viewing, setViewing] = useState<string | null>(null)
  // 팩의 사진은 첫 캐릭터의 것이다.
  const photos = roomId === PRIMARY_ROOM ? state.pack.photos : NO_PHOTOS
  // 크게 보기에서 좌우로 넘기는 순서는 대화에 나온 순서다.
  const characterId = characterOf(roomId)
  const gallery = visible.flatMap((message) => {
    if (message.photoId) {
      const photo = photos[message.photoId]
      return photo ? [{ key: message.photoId, ...photo }] : []
    }
    return (message.images ?? []).map((image) =>
      ({ key: image.id, url: chatPhotoUrl(characterId, image.id), desc: image.description ?? '보낸 사진' }))
  })
  const viewed = gallery.findIndex((item) => item.key === viewing)

  async function deliver(entry: OutgoingMessage) {
    setOutgoing((list) => [...list.filter((other) => other.id !== entry.id), { ...entry, failed: false }])
    const result = await conv.send(roomId, entry.text, entry.id, undefined,
      entry.photos?.map(({ id, bytes }) => ({ id, bytes })))
    if (!result.ok) {
      const reason = FAILURES[result.error.detail ?? '']
      if (entry.photos && reason) setNotice(reason)
      setOutgoing((list) => list.map((other) => (other.id === entry.id ? { ...other, failed: true } : other)))
    }
  }

  const send = (text: string) => {
    setHighlight(null)
    const taken = stage.take()
    void deliver({ id: crypto.randomUUID(), text, at: new Date().toISOString(), failed: false,
      ...(taken.length ? { photos: taken } : {}) })
  }

  /** 가장 오래된 말보다 앞의 한 쪽을 붙인다. 더 없으면 false. */
  const older = useCallback(async (): Promise<boolean> => {
    const oldest = toMessages(eventsNow.current)[0]
    if (!oldest || loadingOlder.current) return false
    loadingOlder.current = true
    try {
      const result = await conv.page(roomId, PAGE, oldest.at)
      if (!result.ok) return false
      const merged = mergeEvents(eventsNow.current, result.data.events)
      eventsNow.current = merged
      setEvents(merged)
      setHasMore(result.data.has_more)
      return result.data.has_more
    } finally {
      loadingOlder.current = false
    }
  }, [conv, roomId])

  /** at의 말이 화면에 올 때까지 옛 쪽을 불러온다. */
  const loadUntil = useCallback(async (reached: (oldest: ChatMessage) => boolean) => {
    for (;;) {
      const oldest = toMessages(eventsNow.current)[0]
      if (!oldest || reached(oldest)) return
      if (!(await older())) return
    }
  }, [older])

  async function jumpTo(hit: Pick<SearchHit, 'seq' | 'at'>) {
    await loadUntil((oldest) => (hit.at ? Date.parse(oldest.at) <= Date.parse(hit.at) : oldest.seq <= hit.seq))
    setHighlight(null)
    requestAnimationFrame(() => setHighlight(hit.seq))
  }

  async function jumpToDate(date: string) {
    await loadUntil((oldest) => day(oldest.at) < date)
    const first = toMessages(eventsNow.current).find((message) => day(message.at) >= date)
    if (first) setHighlight(first.seq)
  }

  useEffect(() => {
    if (jump) void ('date' in jump ? jumpToDate(jump.date) : jumpTo(jump))
  }, [jump]) // eslint-disable-line react-hooks/exhaustive-deps -- 날짜를 고를 때만 옮긴다.

  useEffect(() => {
    if (!active) return
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        setSearching(true)
      } else if (event.key === 'Escape') {
        setSearching(false)
        setHighlight(null)
        setMenu(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active])

  function openMenu(message: ChatMessage, event: MouseEvent) {
    event.preventDefault()
    if (message.redacted) return
    ;(event.currentTarget as HTMLElement).focus() // 닫으면 이 말로 초점이 돌아온다.
    setMenu({ message, at: atPointer(event) })
  }

  async function remove(message: ChatMessage) {
    const result = await conv.remove(roomId, message.seq)
    if (!result.ok) setNotice(result.error.userMessage)
    setRemoving(null)
  }

  const failed = status.failed
  /** 설정에서 풀 수 있는 이유. */
  const fixable = ['auth_failed', 'missing_api_key', 'model_unavailable', 'model_not_found'].includes(failed?.detail ?? '')
  return (
    <section className="chat" aria-label="메시지"
      // 파일을 놓을 수 있는 곳. 막지 않으면 창이 그 파일을 열려고 한다.
      onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault() }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        void stage.add([...event.dataTransfer.files])
        composer.current?.focus()
      }}>
      {state.engine.phase === 'failed' && (
        <Strip tone="error" actions={state.engine.detail === 'schema_too_new'
          ? <Button kind="primary" onClick={() => void window.companion.study!.request({ op: 'releases.open' })}>업데이트 확인</Button>
          : <Button kind="primary" onClick={() => void window.companion.models!.restartEngine()}>다시 시도</Button>}>
          {ENGINE_FAILURES[state.engine.detail ?? ''] ?? '채팅을 시작하지 못했어요. 다시 시도해 주세요.'}
        </Strip>
      )}
      {failed && (
        <Strip tone="error" testId="reply-failed" actions={(
          <>
            {failed.retryable && (
              <Button kind={fixable ? undefined : 'primary'} onClick={() => void conv.retry(roomId, failed.turnId, failed.attempt)}>다시 시도</Button>
            )}
            {fixable && <Button kind="primary" onClick={onSettings}>설정 열기</Button>}
          </>
        )}>{failed.detail === 'auth_failed' ? 'API 키가 올바르지 않아 답장을 받을 수 없어요. 키를 확인해 주세요.'
          : FAILURES[failed.detail ?? ''] ?? '답장을 불러오지 못했어요.'}</Strip>
      )}
      {notice && <Strip tone="info" actions={<Button kind="quiet" onClick={() => setNotice('')}>닫기</Button>}>{notice}</Strip>}
      {searching && (
        <SearchBar roomId={roomId} onJump={jumpTo} onDate={jumpToDate} onClose={() => { setSearching(false); setHighlight(null) }} />
      )}
      <MessageList rows={rows} hasMore={hasMore} onOlder={() => void older()} onRetry={(entry) => void deliver(entry)}
        onMenu={openMenu} highlight={highlight} onToggle={toggleBundle} onCallBack={onCallBack} photos={photos} active={active}
        onPhoto={setViewing} profile={profile} characterId={characterId}
        intro={liveAfter !== null && (
          <Intro profile={profile} status={statusText(room.presence)} since={messages[0]?.at ?? null} suggestions={room.lines.suggestions}
            onSuggest={(text) => { changeDraft(text); composer.current?.focus() }} />
        )} />
      {viewed >= 0 && (
        <PhotoViewer photos={gallery} index={viewed} onIndex={(index) => setViewing(gallery[index]!.key)}
          onClose={() => setViewing(null)} />
      )}
      <div className="visually-hidden" aria-live="polite">{lastSeoha && liveAfter !== null && lastSeoha.seq > liveAfter ? lastSeoha.text : ''}</div>
      <Composer ref={composer} draft={draft} onDraft={changeDraft} onSend={send} stage={stage} />
      {menu && (
        <Menu at={menu.at} onClose={() => setMenu(null)} items={[
          ...(menu.message.text
            ? [{ label: '복사', icon: 'copy' as const, onSelect: () => void navigator.clipboard.writeText(menu.message.text) }] : []),
          { label: '관련 기억 보기', icon: 'brain', onSelect: () => onMemory(menu.message.seq) },
          null,
          { label: '삭제…', icon: 'trash-2', danger: true, onSelect: () => setRemoving(menu.message) },
        ]} />
      )}
      {removing && <ConfirmRemove message={removing} onCancel={() => setRemoving(null)} onConfirm={() => void remove(removing)} />}
    </section>
  )
}

function SearchBar({ roomId, onJump, onDate, onClose }: {
  roomId: string
  onJump: (hit: SearchHit) => void
  onDate: (date: string) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SearchHit[] | null>(null)
  return (
    <div className="search" role="search">
      <form onSubmit={(event) => {
        event.preventDefault()
        if (!query.trim()) return
        void window.companion.conv!.search(roomId, query).then((result) => setHits(result.ok ? result.data : []))
      }}>
        <input value={query} autoFocus aria-label="검색어" placeholder="대화 내용 검색"
          onChange={(event) => setQuery(event.target.value)} />
        <Button type="submit">검색</Button>
        <input type="date" aria-label="날짜로 이동" onChange={(event) => event.target.value && onDate(event.target.value)} />
        <IconButton icon="x" label="닫기" size={18} onClick={onClose} />
      </form>
      {hits && (
        <ul data-testid="search-hits">
          {hits.length === 0 && <li className="empty">검색 결과가 없어요.</li>}
          {hits.map((hit) => (
            <li key={hit.seq}>
              <button type="button" className="quiet" onClick={() => onJump(hit)}>
                <time dateTime={hit.at}>{day(hit.at)}</time> {hit.snippet}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function ConfirmRemove({ message, onCancel, onConfirm }: {
  message: ChatMessage; onCancel: () => void; onConfirm: () => void
}) {
  const { character } = useNames()
  return (
    <Confirm title="메시지를 삭제할까요?" confirm="삭제" onCancel={onCancel} onConfirm={onConfirm}>
      <p>{message.from === 'seoha' ? `${josa(character, '이/가')} 이 답장에서 보낸 메시지가 모두 삭제돼요.`
        : message.images ? '사진과 함께 쓴 글, 그 사진에서 생긴 기억이 삭제돼요.' : '메시지 내용이 삭제돼요.'} 복구할 수 없어요.
        {!message.images && ' 관련 기억은 기억 화면에서 따로 삭제해 주세요.'}</p>
    </Confirm>
  )
}
