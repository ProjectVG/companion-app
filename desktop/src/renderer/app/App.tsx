/**
 * 앱 뼈대(characters.md 1절): 왼쪽 메뉴(친구·채팅·통화·설정), 친구·채팅의 목록과 상세, 나머지 화면.
 * 좁은 창(720px 미만)에서는 목록과 상세를 한 칸씩 보인다.
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Features } from '../../shared/features'
import { PRIMARY_ROOM, primaryRoom, toneOf } from '../../shared/rooms'
import type { Scene, Scenes } from '../../shared/visit'
import { useMainState } from '../shared/useCompanion'
import { NamesContext } from '../shared/names'
import { Icon } from '../shared/ui/Icon'
import type { IconName } from '../shared/ui/icons'
import { Empty, Loading, PaneHead } from '../shared/ui/Pane'
import { profilePhoto } from './profile'
import { DialProblem, SleepConfirm, useDial } from './CallButtons'
import { CallsScreen } from './calls/CallsScreen'
import { useCalls } from './calls/useCalls'
import { FeedScreen } from './feed/FeedScreen'
import { Onboarding } from './Onboarding'
import { ChatList } from './rooms/ChatList'
import { FriendList } from './rooms/FriendList'
import { MemoryDrawer } from './rooms/MemoryDrawer'
import { chatRooms } from './rooms/order'
import { Profile } from './rooms/Profile'
import { RoomView, type Jump } from './rooms/RoomView'
import { HistoryTab } from './study/HistoryTab'
import { SettingsScreen, type SettingsPage } from './study/SettingsScreen'
import { SceneView } from './visit/SceneView'
import { VisitScreen } from './visit/VisitScreen'

type Screen = 'friends' | 'chats' | 'calls' | 'feed' | 'visit' | 'settings'
type Split = 'friends' | 'chats'

/** 오른쪽 칸에 보이는 것. back은 서랍·기록에서 돌아갈 곳. */
interface Detail {
  kind: 'room' | 'profile' | 'drawer' | 'history'
  roomId: string
  focusSeq?: number | null
  back?: Detail
}

const SCREENS: { id: Screen; label: string; icon: IconName }[] = [
  { id: 'friends', label: '친구', icon: 'users' },
  { id: 'chats', label: '채팅', icon: 'message-circle' },
  { id: 'calls', label: '통화', icon: 'phone' },
  { id: 'feed', label: '피드', icon: 'image' },
  { id: 'visit', label: '놀러 가기', icon: 'compass' },
  { id: 'settings', label: '설정', icon: 'settings' },
]

const TITLES: Record<Screen, string> = { friends: '친구', chats: '채팅', calls: '통화', feed: '피드', visit: '놀러 가기', settings: '설정' }
const PANELS = { profile: '프로필', drawer: '기억 서랍', history: '날짜별 기록' }

/** 켜 둔 기능의 화면만, 보이는 차례대로 Ctrl+숫자를 붙인다. */
const screensFor = (features: Features | undefined) => SCREENS
  .filter(({ id }) => (id !== 'feed' && id !== 'visit') || !!features?.[id])
  .map((entry, index) => ({ ...entry, key: String(index + 1) }))

/** 쓰던 한글 조합을 끝내고 옮긴다(characters.md 7.1). 입력칸에서 초점이 빠지면 조합이 확정된다. */
function finishTyping(): void {
  const focused = document.activeElement
  if (focused instanceof HTMLTextAreaElement || focused instanceof HTMLInputElement) focused.blur()
}

export function App() {
  const state = useMainState()
  const features = state?.features
  const screens = useMemo(() => screensFor(features), [features])
  const rooms = state?.rooms ?? {}
  const [screen, setScreen] = useState<Screen>('chats')
  const [details, setDetails] = useState<Record<Split, Detail | null>>({ friends: null, chats: null })
  /** 한 번 연 방은 띄워 둔다. */
  const [opened, setOpened] = useState<string[]>([])
  const [jump, setJump] = useState<{ roomId: string; to: Jump } | null>(null)
  const [settingsPage, setSettingsPage] = useState<SettingsPage>('general')
  /** 좁은 창에서 설정의 분류 대신 내용을 보인다. 바로 가기로 왔거나 분류를 골랐을 때. */
  const [settingsOpen, setSettingsOpen] = useState(false)
  const dial = useDial(state)
  /** 이어진 방들. 하나씩 이어질 때마다 통화 목록을 다시 읽는다. */
  const connected = Object.values(rooms).filter((room) => room.conversation.connected).map((room) => room.id).sort().join(' ')
  const history = useCalls(connected, screen === 'calls')

  const split: Split | null = screen === 'friends' || screen === 'chats' ? screen : null
  const detail = split && details[split] && rooms[details[split].roomId] ? details[split] : null

  const show = useCallback((tab: Split, next: Detail | null) => {
    finishTyping()
    setDetails((all) => ({ ...all, [tab]: next }))
    setScreen(tab)
    if (next?.kind === 'room') setOpened((list) => (list.includes(next.roomId) ? list : [...list, next.roomId]))
  }, [])
  const openRoom = useCallback((roomId: string) => show('chats', { kind: 'room', roomId }), [show])
  const go = useCallback((next: Screen) => {
    finishTyping()
    setSettingsOpen(false)
    setScreen(next)
  }, [])

  // 켰을 때는 마지막에 보던 방을 연다.
  const first = state?.app.onboarded ? state.activeRoom : ''
  const restored = useRef(false)
  useEffect(() => {
    if (restored.current || !first) return
    restored.current = true
    openRoom(first)
  }, [first, openRoom])

  // 팩에 장면이 없으면 놀러 가기 메뉴를 감춘다.
  const [scenes, setScenes] = useState<Scenes | null>(null)
  const packRev = state?.pack.rev
  const [visiting, setVisiting] = useState<{ scene: Scene; sessionId: string; base: number } | null>(null)
  const [leaving, setLeaving] = useState(false)
  useEffect(() => {
    void window.companion.visit!.request({ op: 'scenes' }).then((result) => result.ok && setScenes(result.data))
  }, [packRev])
  const left = useCallback(() => {
    setVisiting(null)
    setLeaving(false)
    setScreen('chats')
  }, [])
  const hasScenes = !!scenes?.scenes.length

  // 알림을 눌러 연 경우 그 방을, 여러 명이거나 지운 친구면 채팅 목록을 연다.
  const openChat = state?.app.openChat ?? 0
  const openChatRoom = state?.app.openRoom ?? ''
  useEffect(() => {
    if (!openChat) return
    if (openChatRoom) openRoom(openChatRoom)
    else show('chats', null)
    setLeaving(true) // 장면에 있었으면 인사하고 나온다. 아니면 다음에 들어갈 때 지운다.
  }, [openChat]) // eslint-disable-line react-hooks/exhaustive-deps -- 누를 때마다 openChat이 늘어난다.

  // 보이는 방을 main에 알린다. 읽음과 알림이 이 값을 따른다.
  const onboarded = !!state?.app.onboarded
  const shown = onboarded && !visiting && detail?.kind === 'room' ? detail.roomId : null
  useEffect(() => {
    if (!onboarded) return
    const tell = () => void window.companion.conv!.seen(shown)
    tell()
    window.addEventListener('focus', tell)
    return () => window.removeEventListener('focus', tell)
  }, [shown, onboarded])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // 장면 안에서는 나가기(Esc)로만 옮긴다.
      if (!event.ctrlKey || visiting) return
      // Ctrl+Tab: 채팅 목록의 다음 방. Shift를 함께 누르면 이전 방.
      if (event.key === 'Tab') {
        const list = chatRooms(rooms)
        if (!list.length) return
        event.preventDefault()
        const now = list.findIndex((room) => room.id === shown)
        const step = event.shiftKey ? -1 : 1
        openRoom(list[(now + step + list.length) % list.length]!.id)
        return
      }
      const found = screens.find((entry) => entry.key === event.key)
      if (!found || (found.id === 'visit' && !hasScenes)) return
      event.preventDefault()
      go(found.id)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [visiting, hasScenes, screens, rooms, shown, openRoom, go])

  const appName = state?.app.appName
  useEffect(() => { if (appName) document.title = appName }, [appName])

  if (!state) return <main><Loading /></main>
  const primary = primaryRoom(state)
  const names = { character: primary.name || state.app.characterName, app: state.app.appName }
  if (!state.app.onboarded) return <NamesContext value={names}><Onboarding state={state} /></NamesContext>
  const unread = Object.values(rooms).reduce((sum, room) => sum + room.conversation.unread, 0)
  const face = profilePhoto(scenes?.faces, primary.presence?.outfit)
  const openSettings = (page: SettingsPage) => { go('settings'); setSettingsPage(page); setSettingsOpen(true) }
  const removed = () => show('friends', null)
  const room = detail ? rooms[detail.roomId]! : null
  const panel = (kind: 'drawer' | 'history' | 'profile', roomId: string, focusSeq: number | null = null) =>
    split && show(split, { kind, roomId, focusSeq, ...(detail ? { back: detail } : {}) })
  const back = () => split && show(split, detail?.back ?? null)

  return (
    <NamesContext value={names}>
    <div className="app" data-connected={!!connected}>
      <nav className="rail" aria-label="화면">
        {screens.filter((entry) => entry.id !== 'visit' || hasScenes).map((entry) => (<Fragment key={entry.id}>
          {/* 같이 있기는 화면이 아니라 오버레이를 부르는 토글이고, 설정 바로 위에 둔다. */}
          {entry.id === 'settings' && state.features.together && (
            <button type="button" className="nav toggle" aria-pressed={state.overlay.open} title="같이 있기 (Ctrl+Alt+S)"
              onClick={() => void window.companion.overlay!.toggle()}>
              <span className="glyph"><Icon name="sparkles" size={22} /></span>
              <span className="label">같이 있기</span>
            </button>
          )}
          <button type="button" className={`nav${entry.id === 'settings' && !state.features.together ? ' last' : ''}`}
            aria-current={screen === entry.id ? 'page' : undefined}
            title={`${entry.label} (Ctrl+${entry.key})`} onClick={() => go(entry.id)}>
            <span className="glyph">
              <Icon name={entry.icon} size={22} />
              {entry.id === 'chats' && unread > 0 && <span className="badge" aria-label={`안 읽은 말 ${unread}개`}>{unread > 99 ? '99+' : unread}</span>}
              {entry.id === 'calls' && history.missed > 0
                && <span className="badge" aria-label={`부재중 ${history.missed}개`}>{history.missed}</span>}
              {entry.id === 'feed' && state.feed.unseen && <span className="dot" role="img" aria-label="새 글" />}
            </span>
            <span className="label">{entry.label}</span>
          </button>
        </Fragment>))}
      </nav>
      <main>
        {/* 다른 화면을 볼 때도 방은 그대로 둔다(스크롤 자리, 보내는 중인 말). */}
        <div className="stack split" data-active={!!split} data-detail={!!detail}>
          <aside className="listpane" aria-label={TITLES[split ?? 'chats']}>
            <PaneHead title={TITLES[split ?? 'chats']} />
            <div className="list-scroll">
              {split === 'friends' ? (
                <FriendList rooms={rooms} current={detail?.roomId ?? ''} face={face} ready={state.engine.phase === 'ready' || !!connected}
                  onOpen={(roomId) => show('friends', { kind: 'profile', roomId })} onAdded={openRoom} />
              ) : (
                <ChatList rooms={rooms} current={detail?.roomId ?? ''} face={face} onOpen={openRoom} />
              )}
            </div>
          </aside>
          <div className="detail">
            {!detail && (split === 'friends'
              ? <Empty title="친구를 골라 주세요">프로필과 기억 서랍, 설정이 여기에 보여요.</Empty>
              : <Empty title="대화를 골라 주세요">나눈 이야기가 여기에 보여요.</Empty>)}
            {detail && room && detail.kind !== 'room' && (
              <NamesContext value={{ character: room.name, app: state.app.appName, tone: toneOf(room.characterId) }}>
                <PaneHead column title={PANELS[detail.kind]} sub={detail.kind === 'profile' ? undefined : room.name}
                  onBack={back} narrowBack={!detail.back} />
                <DialProblem dial={dial} state={state} roomId={room.id} onSettings={openSettings} />
                <div className={room.ok || detail.kind !== 'profile' ? 'scroll' : 'fill'} key={`${detail.kind}:${room.id}`}>
                  {detail.kind === 'profile' && (
                    <Profile room={room} face={room.id === PRIMARY_ROOM ? face : null} features={state.features}
                      onChat={() => openRoom(room.id)} onCall={(video) => dial.call(room.id, video)}
                      onDrawer={() => panel('drawer', room.id)} onHistory={() => panel('history', room.id)} onRemoved={removed} />
                  )}
                  {detail.kind === 'drawer' && (
                    <MemoryDrawer room={room} focusSeq={detail.focusSeq ?? null}
                      onClearFocus={() => split && show(split, { ...detail, focusSeq: null })}
                      onSource={(seq) => {
                        // at을 모르면 그 번호가 보일 때까지 옛 말을 불러온다.
                        setJump({ roomId: room.id, to: { seq, at: '' } })
                        openRoom(room.id)
                      }} />
                  )}
                  {detail.kind === 'history' && (
                    <HistoryTab room={room} onOpen={(date) => {
                      setJump({ roomId: room.id, to: { date } })
                      openRoom(room.id)
                    }} />
                  )}
                </div>
              </NamesContext>
            )}
            {opened.filter((id) => rooms[id]).map((id) => (
              <div key={id} className="stack room" data-active={shown === id} data-room={id}>
                <RoomView state={state} room={rooms[id]!} active={shown === id} face={face}
                  jump={jump?.roomId === id ? jump.to : null} dial={dial}
                  onBack={() => show('chats', null)} onProfile={() => panel('profile', id)} onHistory={() => panel('history', id)}
                  onMemory={(seq) => panel('drawer', id, seq)} onSettings={openSettings} onRemoved={removed} />
              </div>
            ))}
          </div>
        </div>
        {!split && (
          <div className="screen">
            {screen !== 'settings' && <PaneHead title={TITLES[screen]} column={screen === 'calls'} />}
            {screen === 'visit' && scenes && (
              <VisitScreen scenes={scenes} state={state}
                onEnter={(scene, sessionId, base) => { setLeaving(false); setVisiting({ scene, sessionId, base }) }} />
            )}
            {screen === 'calls' && (
              <>
                <DialProblem dial={dial} state={state} onSettings={openSettings} />
                <CallsScreen history={history} waiting={state.engine.phase !== 'failed'} rooms={rooms} profile={face}
                  video={state.features.video} onCallBack={(roomId, video) => dial.call(roomId, video)}
                  onFriends={() => show('friends', null)}
                  onOpen={(call) => {
                    setJump({ roomId: call.roomId, to: call.first_seq !== null ? { seq: call.first_seq, at: call.first_at ?? call.at }
                      : { date: new Date(call.at).toLocaleDateString('sv-SE') } })
                    openRoom(call.roomId)
                  }} />
              </>
            )}
            {screen === 'feed' && <FeedScreen state={state} profile={face} />}
            {screen === 'settings' && (
              <SettingsScreen state={state} page={settingsPage} open={settingsOpen} onBack={() => setSettingsOpen(false)}
                onPage={(page) => { finishTyping(); setSettingsPage(page); setSettingsOpen(true) }} />
            )}
          </div>
        )}
      </main>
      <SleepConfirm dial={dial} state={state} />
      {visiting && scenes && (
        <SceneView scene={visiting.scene} avatar={scenes.avatar ?? null} sessionId={visiting.sessionId} base={visiting.base}
          state={state}
          leaving={leaving} onLeave={left} />
      )}
    </div>
    </NamesContext>
  )
}
