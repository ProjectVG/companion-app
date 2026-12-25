/** 설정: 앱 전체의 것만 남는다(일반, 목소리·팩, 정보). 기억은 서랍, 기록은 방, 친구 설정은 프로필에 있다. */
import { useState } from 'react'
import type { MainState } from '../../../shared/ipc'
import { CharacterTab } from './CharacterTab'
import { InfoTab } from './InfoTab'
import { SettingsTab } from './SettingsTab'

export type SettingsPage = 'general' | 'voice' | 'info'

const TABS: { id: SettingsPage; label: string }[] = [
  { id: 'general', label: '일반' }, { id: 'voice', label: '목소리·팩' }, { id: 'info', label: '정보' },
]

export function SettingsScreen({ state, tab, onTab }: {
  state: MainState
  tab: SettingsPage
  onTab: (tab: SettingsPage) => void
}) {
  const [error, setError] = useState('')
  return (
    <div className="study">
      <div className="tabs" role="tablist">
        {TABS.map((entry) => (
          <button key={entry.id} type="button" role="tab" aria-selected={tab === entry.id} className="quiet"
            onClick={() => { setError(''); onTab(entry.id) }}>{entry.label}</button>
        ))}
      </div>
      {error && <p className="banner error" role="alert">{error}</p>}
      {tab === 'general' && <SettingsTab state={state} onError={setError} />}
      {tab === 'voice' && <CharacterTab state={state} onError={setError} />}
      {tab === 'info' && <InfoTab version={state.app.version} feed={state.features.feed} onError={setError} />}
    </div>
  )
}
