/** 프로필의 이미지 묶음: 파일 선택, AI 생성, 제거. */
import { useState } from 'react'
import { PORTRAIT_ERRORS } from '../../../shared/portrait'
import type { Room } from '../../../shared/rooms'
import { Button } from '../../shared/ui/Button'
import { Group, SettingRow } from '../../shared/ui/Rows'
import { CropDialog } from './CropDialog'

export function PortraitGroup({ room, hasKey }: { room: Room; hasKey: boolean }) {
  const api = window.companion.portrait!
  const [picked, setPicked] = useState<{ roomId: string; src: string } | null>(null)
  const [error, setError] = useState('')
  const { busy, source } = room.portrait
  const failed = room.portrait.error ? PORTRAIT_ERRORS[room.portrait.error] : ''

  async function pick() {
    setError('')
    const result = await api.request({ op: 'pick' })
    if (!result.ok) return setError(result.error.userMessage)
    if (result.data) setPicked({ roomId: room.id, src: result.data.dataUrl })
  }

  async function run(request: Parameters<typeof api.request>[0]) {
    setError('')
    const result = await api.request(request)
    if (!result.ok) setError(result.error.userMessage)
  }

  return (
    <Group title="프로필 이미지">
      <SettingRow name="이미지 선택" desc={error ? <span className="bad" role="alert">{error}</span> : 'PNG, JPEG, WebP'}>
        <Button aria-label="이미지 선택" onClick={() => void pick()}>선택…</Button>
      </SettingRow>
      <SettingRow name="AI 생성" off={!hasKey}
        desc={!hasKey ? '설정의 AI 연결에서 API 키를 입력해 주세요.'
          : busy ? <span role="status">만드는 중이에요. 1~2분 걸릴 수 있어요.</span>
            : <>{failed && <><span className="bad" role="alert">{failed}</span><br /></>}같은 인물로 새로 그려요. 누를 때마다 OpenAI 요금이 청구돼요.</>}>
        <Button disabled={!hasKey || busy} onClick={() => void run({ op: 'generate', roomId: room.id })}>
          {busy ? '생성 중…' : source ? '다시 생성' : 'AI로 생성'}
        </Button>
      </SettingRow>
      <SettingRow name="이미지 제거" off={!source}>
        <Button aria-label="이미지 제거" disabled={!source} onClick={() => void run({ op: 'remove', roomId: room.id })}>제거</Button>
      </SettingRow>
      {picked?.roomId === room.id && (
        <CropDialog src={picked.src} onCancel={() => setPicked(null)}
          onError={() => { setPicked(null); setError('이미지를 열지 못했어요. 다른 파일을 선택해 주세요.') }}
          onSave={(bytes) => { setPicked(null); void run({ op: 'save', roomId: room.id, bytes }) }} />
      )}
    </Group>
  )
}
