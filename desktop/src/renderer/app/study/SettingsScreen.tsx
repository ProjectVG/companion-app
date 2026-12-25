/** 설정: 왼쪽에서 분류를 고르고 오른쪽에서 바꾼다. 앱 전체의 것만 있고, 친구마다 다른 것은 프로필에 있다. */
import { useState } from 'react'
import type { MainState } from '../../../shared/ipc'
import { Icon } from '../../shared/ui/Icon'
import type { IconName } from '../../shared/ui/icons'
import { PaneHead } from '../../shared/ui/Pane'
import { arrowFocus } from '../rooms/arrowFocus'
import { useLoaded } from './api'
import { AiPage, DataPage, GeneralPage, InfoPage, NotifyPage, VoicePage, voiceText, type EngineChanges, type Shared } from './pages'

export type SettingsPage = 'general' | 'notify' | 'voice' | 'ai' | 'data' | 'info'

const PAGES: { id: SettingsPage; label: string; icon: IconName }[] = [
  { id: 'general', label: '일반', icon: 'app-window' }, { id: 'notify', label: '알림', icon: 'bell' },
  { id: 'voice', label: '음성 및 통화', icon: 'mic' }, { id: 'ai', label: 'AI 연결', icon: 'plug' },
  { id: 'data', label: '데이터 관리', icon: 'database' }, { id: 'info', label: '앱 정보', icon: 'info' },
]

/** 분류 아래 한 줄. 지금 상태를 알 수 있으면 상태를, 아니면 무엇이 있는지 적는다. */
function summary(page: SettingsPage, state: MainState, shared: Shared): string {
  const proactive = shared.settings?.proactive
  switch (page) {
    case 'general': return '이름, 테마, 캐릭터 팩'
    case 'notify': return state.app.doNotDisturb ? '방해 금지 켜짐'
      : proactive ? `선톡 제한 ${proactive.quiet_start}~${proactive.quiet_end}` : '방해 금지, 선톡 제한 시간'
    case 'voice': return state.voice.phase === 'off' ? '음성 꺼짐' : `음성: ${voiceText(state.voice)}`
    case 'ai': return !state.app.hasKey ? 'API 키 없음' : state.models.phase === 'ready' ? 'API 키 저장됨' : '기억 검색 모델 설치 필요'
    case 'data': return '내보내기, 삭제'
    case 'info': return `버전 ${state.app.version}`
  }
}

export function SettingsScreen({ state, page, open, onPage, onBack }: {
  state: MainState
  page: SettingsPage
  /** 좁은 창에서 분류 대신 내용을 보인다. */
  open: boolean
  onPage: (page: SettingsPage) => void
  onBack: () => void
}) {
  const shared = useShared(state)
  return (
    <div className="split" data-detail={open}>
      <aside className="listpane">
        <PaneHead title="설정" />
        <nav className="items" aria-label="설정 분류" onKeyDown={arrowFocus}>
          {PAGES.map((entry) => (
            <button key={entry.id} type="button" className="item category" data-item aria-current={page === entry.id ? 'true' : undefined}
              data-page={entry.id} onClick={() => onPage(entry.id)}>
              <Icon name={entry.icon} size={20} />
              <span className="item-text"><strong>{entry.label}</strong><small>{summary(entry.id, state, shared)}</small></span>
            </button>
          ))}
        </nav>
      </aside>
      <section className="detail" aria-label={PAGES.find((entry) => entry.id === page)!.label}>
        <PaneHead title={PAGES.find((entry) => entry.id === page)!.label} column onBack={onBack} narrowBack />
        <div className="scroll" key={page}>
          <div className="column-body">
            {page === 'general' && <GeneralPage state={state} />}
            {page === 'notify' && <NotifyPage state={state} shared={shared} />}
            {page === 'voice' && <VoicePage state={state} />}
            {page === 'ai' && <AiPage state={state} shared={shared} />}
            {page === 'data' && <DataPage />}
            {page === 'info' && <InfoPage state={state} />}
          </div>
        </div>
      </section>
    </div>
  )
}

/** 함께 쓰는 설정도 엔진에는 친구의 요청으로 읽고 쓴다. 열려 있는 첫 친구를 쓴다. 어느 친구로 바꿔도 같다. */
function useShared(state: MainState): Shared {
  const [error, setError] = useState('')
  const room = Object.values(state.rooms).find((entry) => entry.ok)
  const roomId = room?.id ?? ''
  const { data: settings, setData } = useLoaded({ op: 'engine.settings', roomId },
    room?.conversation.connected ? `${roomId}:${room.conversation.sessionEpoch}` : null, setError)
  async function update(changes: EngineChanges) {
    const result = await window.companion.study!.request({ op: 'engine.update', roomId, changes })
    if (!result.ok) return result.error.userMessage
    setData(result.data)
    return null
  }
  return { settings, error, update }
}
