/** 친구 삭제와 대화 새로 시작: 지우기 전에 말과 기억의 수를 보여 준다. 되돌릴 수 없다. */
import { useEffect, useState } from 'react'
import { josa } from '../../../shared/names'
import type { Room } from '../../../shared/rooms'
import { Confirm } from '../../shared/ui/Confirm'

export type Ending = 'remove' | 'reset'

export function EndDialog({ room, kind, onClose, onDone, onError }: {
  room: Room; kind: Ending; onClose: () => void; onDone: () => void; onError: (message: string) => void
}) {
  const [counts, setCounts] = useState<{ messages: number; memories: number } | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!room.ok) return
    void window.companion.rooms!.request({ op: 'counts', roomId: room.id }).then((result) => result.ok && setCounts(result.data))
  }, [room.id, room.ok])

  async function end() {
    setBusy(true)
    const result = await window.companion.rooms!.request({ op: kind, roomId: room.id })
    onClose()
    if (result.ok) onDone()
    else onError(result.error.userMessage)
  }

  return (
    <Confirm title={kind === 'remove' ? `${josa(room.name, '을/를')} 친구에서 지울까요?` : '대화를 새로 시작할까요?'}
      confirm={kind === 'remove' ? '친구 삭제' : '지우고 새로 시작'} disabled={busy} onCancel={onClose} onConfirm={() => void end()}>
      <p>
        {counts ? `말 ${counts.messages}개와 기억 ${counts.memories}개를 ` : '대화와 기억을 '}
        지워요. 되돌릴 수 없어요.{kind === 'reset' ? ` ${josa(room.name, '은/는')} 친구로 남아요.` : ''}
      </p>
    </Confirm>
  )
}
