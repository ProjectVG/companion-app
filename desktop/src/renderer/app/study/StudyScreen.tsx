/** 서재: 기억, 기록, 캐릭터, 설정, 정보. */
import { useState } from 'react'
import type { MainState } from '../../../shared/ipc'
import { CharacterTab } from './CharacterTab'
import { HistoryTab } from './HistoryTab'
import { InfoTab } from './InfoTab'
import { MemoryTab } from './MemoryTab'
import { SettingsTab } from './SettingsTab'

export type StudyTab = 'memory' | 'history' | 'character' | 'settings' | 'info'

const TABS: { id: StudyTab; label: string }[] = [
  { id: 'memory', label: '기억' }, { id: 'history', label: '기록' },
  { id: 'character', label: '캐릭터' },
  { id: 'settings', label: '설정' }, { id: 'info', label: '정보' },
]

export function StudyScreen({ state, tab, onTab, focusSeq, onClearFocus, onOpenDate }: {
  state: MainState
  tab: StudyTab
  onTab: (tab: StudyTab) => void
  focusSeq: number | null
  onClearFocus: () => void
  onOpenDate: (date: string) => void
}) {
  const [error, setError] = useState('')
  const epoch = state.engine.sessionEpoch
  return (
    <div className="study">
      <div className="tabs" role="tablist">
        {TABS.map((entry) => (
          <button key={entry.id} type="button" role="tab" aria-selected={tab === entry.id} className="quiet"
            onClick={() => { setError(''); onTab(entry.id) }}>{entry.label}</button>
        ))}
      </div>
      {error && <p className="banner error" role="alert">{error}</p>}
      {tab === 'memory' && <MemoryTab epoch={epoch} focusSeq={focusSeq} onClearFocus={onClearFocus} onError={setError} />}
      {tab === 'history' && <HistoryTab epoch={epoch} onOpen={onOpenDate} onError={setError} />}
      {tab === 'character' && <CharacterTab state={state} onError={setError} />}
      {tab === 'settings' && <SettingsTab state={state} onError={setError} />}
      {tab === 'info' && <InfoTab version={state.app.version} feed={state.features.feed} onError={setError} />}
    </div>
  )
}
