/** 앱 뼈대(screens.md 1절): 왼쪽 레일, 머리글(캐릭터가 지금 하는 일), 선택한 화면. */
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import type { Features } from '../../shared/features'
import type { Scene, Scenes } from '../../shared/visit'
import { useMainState } from '../shared/useCompanion'
import { NamesContext } from '../shared/names'
import { Avatar } from '../shared/ui/Avatar'
import { Icon } from '../shared/ui/Icon'
import type { IconName } from '../shared/ui/icons'
import { presenceText, profilePhoto } from './profile'
import { CALL_BLOCK_TEXT } from '../../shared/call'
import { CallButtons, useDial } from './CallButtons'
import { CallsScreen } from './calls/CallsScreen'
import { useCalls } from './calls/useCalls'
import { ChatScreen } from './chat/ChatScreen'
import { FeedScreen } from './feed/FeedScreen'
import { Onboarding } from './Onboarding'
import { StudyScreen, type StudyTab } from './study/StudyScreen'
import { SceneView } from './visit/SceneView'
import { VisitScreen } from './visit/VisitScreen'

type Screen = 'chat' | 'calls' | 'feed' | 'visit' | 'study'

const SCREENS: { id: Screen; label: string; icon: IconName }[] = [
  { id: 'chat', label: '메시지', icon: 'message-circle' },
  { id: 'calls', label: '통화', icon: 'phone' },
  { id: 'feed', label: '피드', icon: 'image' },
  { id: 'visit', label: '놀러 가기', icon: 'compass' },
  { id: 'study', label: '서재', icon: 'book-open' },
]

/** 켜 둔 기능의 화면만, 보이는 차례대로 Ctrl+숫자를 붙인다. */
const screensFor = (features: Features | undefined) => SCREENS
  .filter(({ id }) => (id !== 'feed' && id !== 'visit') || !!features?.[id])
  .map((entry, index) => ({ ...entry, key: String(index + 1) }))

export function App() {
  const state = useMainState()
  const features = state?.features
  const screens = useMemo(() => screensFor(features), [features])
  const [screen, setScreen] = useState<Screen>('chat')
  const [tab, setTab] = useState<StudyTab>('memory')
  const [focusSeq, setFocusSeq] = useState<number | null>(null)
  const [jump, setJump] = useState<{ date: string } | { seq: number; at: string } | null>(null)
  const dial = useDial(state)
  const history = useCalls(!!state?.conversation.connected, screen === 'calls')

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
    setScreen('chat')
  }, [])
  const hasScenes = !!scenes?.scenes.length

  // 알림을 눌러 연 경우 메시지 화면을 보여 준다.
  const openChat = state?.app.openChat ?? 0
  useEffect(() => {
    if (!openChat) return
    setScreen('chat')
    setLeaving(true) // 장면에 있었으면 인사하고 나온다. 아니면 다음에 들어갈 때 지운다.
  }, [openChat])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const found = event.ctrlKey && screens.find((entry) => entry.key === event.key)
      // 장면 안에서는 나가기(Esc)로만 옮긴다.
      if (!found || visiting || (found.id === 'visit' && !hasScenes)) return
      event.preventDefault()
      setScreen(found.id)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [visiting, hasScenes, screens])

  const appName = state?.app.appName
  useEffect(() => { if (appName) document.title = appName }, [appName])

  if (!state) return <main className="loading">불러오는 중…</main>
  const names = { character: state.app.characterName, app: state.app.appName }
  if (!state.app.onboarded) return <NamesContext value={names}><Onboarding state={state} /></NamesContext>
  const unread = state.conversation.unread
  const profile = profilePhoto(scenes?.faces, state.presence.current?.outfit)
  return (
    <NamesContext value={names}>
    <div className="app" data-connected={state.conversation.connected}>
      <nav className="rail" aria-label="화면">
        {screens.filter((entry) => entry.id !== 'visit' || hasScenes).map((entry) => (<Fragment key={entry.id}>
          {/* 같이 있기는 화면이 아니라 오버레이를 부르는 토글이고, 서재 바로 위에 둔다. */}
          {entry.id === 'study' && state.features.together && (
            <button type="button" className="nav toggle" aria-pressed={state.overlay.open} title="같이 있기 (Ctrl+Alt+S)"
              onClick={() => void window.companion.overlay!.toggle()}>
              <span className="glyph"><Icon name="sparkles" size={22} /></span>
              <span className="label">같이 있기</span>
            </button>
          )}
          <button type="button" className="nav" aria-current={screen === entry.id ? 'page' : undefined}
            title={`${entry.label} (Ctrl+${entry.key})`} onClick={() => setScreen(entry.id)}>
            <span className="glyph">
              <Icon name={entry.icon} size={22} />
              {entry.id === 'chat' && unread > 0 && <span className="badge" aria-label={`안 읽은 말 ${unread}개`}>{unread > 99 ? '99+' : unread}</span>}
              {entry.id === 'calls' && history.missed > 0
                && <span className="badge" aria-label={`부재중 ${history.missed}개`}>{history.missed}</span>}
              {entry.id === 'feed' && state.feed.unseen && <span className="dot" role="img" aria-label="새 글" />}
            </span>
            <span className="label">{entry.label}</span>
          </button>
        </Fragment>))}
      </nav>
      <main>
        <header>
          {(screen === 'chat' || screen === 'visit') ? (
            <div className="who">
              <Avatar src={profile} size={36} />
              <div>
                <h1>{names.character}</h1>
                <p className="presence" data-testid="presence">{presenceText(state.presence.current)}</p>
              </div>
            </div>
          ) : (
            <h1>{screen === 'calls' ? '통화' : screen === 'feed' ? '피드' : '서재'}</h1>
          )}
          {screen === 'chat' && <CallButtons dial={dial} state={state}
            onSettings={() => { setTab('character'); setScreen('study') }} />}
        </header>
        {/* 화면을 바꿔도 대화는 그대로 둔다. */}
        <div className="screen" hidden={screen !== 'chat'}>
          <ChatScreen state={state} profile={profile} jump={jump} onCallBack={() => dial.call(false)}
            onMemory={(seq) => { setFocusSeq(seq); setTab('memory'); setScreen('study') }}
            onSettings={() => { setTab('settings'); setScreen('study') }} />
        </div>
        {screen === 'visit' && scenes && (
          <div className="screen">
            <VisitScreen scenes={scenes} state={state}
              onEnter={(scene, sessionId, base) => { setLeaving(false); setVisiting({ scene, sessionId, base }) }} />
          </div>
        )}
        {screen === 'calls' && (
          <div className="screen">
            <CallsScreen calls={history.calls} profile={profile} video={state.features.video}
              problem={dial.problem ? CALL_BLOCK_TEXT[dial.problem] : ''} onCallBack={(video) => dial.call(video)}
              onOpen={(call) => {
                setJump(call.first_seq !== null ? { seq: call.first_seq, at: call.first_at ?? call.at }
                  : { date: new Date(call.at).toLocaleDateString('sv-SE') })
                setScreen('chat')
              }} />
          </div>
        )}
        {screen === 'feed' && (
          <div className="screen">
            <FeedScreen state={state} profile={profile} />
          </div>
        )}
        {screen === 'study' && (
          <div className="screen">
            <StudyScreen state={state} tab={tab} onTab={setTab} focusSeq={focusSeq} onClearFocus={() => setFocusSeq(null)}
              onOpenDate={(date) => { setJump({ date }); setScreen('chat') }} />
          </div>
        )}
      </main>
      {visiting && scenes && (
        <SceneView scene={visiting.scene} avatar={scenes.avatar ?? null} sessionId={visiting.sessionId} base={visiting.base}
          state={state}
          leaving={leaving} onLeave={left} />
      )}
    </div>
    </NamesContext>
  )
}
