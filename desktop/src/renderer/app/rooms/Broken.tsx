/** 한 친구의 데이터를 열 수 없을 때: 그 방만 안내하고 삭제와 폴더 열기를 둔다. 나머지는 정상이다. */
import type { Room } from '../../../shared/rooms'
import { Button } from '../../shared/ui/Button'
import { Group, SettingRow } from '../../shared/ui/Rows'
import { Strip } from '../../shared/ui/Pane'

/** error는 지우지 못한 이유. */
export function Broken({ room, error, onRemove }: { room: Room; error: string; onRemove: () => void }) {
  const open = async () => {
    const result = await window.companion.rooms!.request({ op: 'folder', roomId: room.id })
    return result.ok ? null : result.error.userMessage
  }
  return (
    <>
      <Strip tone="error">{room.name || '이 친구'}의 데이터를 열 수 없어요. 다른 친구와는 계속 대화할 수 있어요.</Strip>
      <div className="scroll">
        <div className="column-body">
          <Group title="데이터 관리">
            <SettingRow name="데이터 폴더" desc="파일을 직접 확인하거나 백업할 수 있어요.">
              {(save) => <Button aria-label="데이터 폴더 열기" onClick={() => void save(open(), true)}>폴더 열기</Button>}
            </SettingRow>
            <SettingRow name="친구 삭제" desc={error ? <span className="bad" role="alert">{error}</span> : '대화와 기억이 모두 삭제되고 복구할 수 없어요.'}>
              <Button kind="danger" aria-label="친구 삭제" onClick={onRemove}>삭제…</Button>
            </SettingRow>
          </Group>
        </div>
      </div>
    </>
  )
}
