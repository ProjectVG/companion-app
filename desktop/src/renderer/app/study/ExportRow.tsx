/** 파일로 내보내는 줄. 압축에 몇 초 걸리기도 해서 끝날 때까지 버튼을 잠그고 진행을 보인다. */
import { useState } from 'react'
import type { StudyRequest } from '../../../shared/ipc'
import { Button } from '../../shared/ui/Button'
import { SettingRow } from '../../shared/ui/Rows'

export function ExportRow({ name, desc, request }: { name: string; desc: string; request: StudyRequest }) {
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState('')
  async function run() {
    if (busy) return
    setBusy(true); setDone(false); setError('')
    const result = await window.companion.study!.request(request)
    setBusy(false)
    if (!result.ok) setError(result.error.userMessage)
    else setDone(!!result.data) // 저장할 곳을 고르는 창을 닫으면 false다.
  }
  return (
    <SettingRow name={name} desc={error ? <span className="bad" role="alert">{error}</span> : desc}>
      <span className="unit" role="status">{busy ? '내보내는 중…' : done ? '내보냈어요.' : ''}</span>
      {/* disabled로 끄면 키보드 초점을 잃어서 aria-disabled로 잠근다. */}
      <Button aria-label={name} aria-disabled={busy || undefined} onClick={() => void run()}>내보내기</Button>
    </SettingRow>
  )
}
