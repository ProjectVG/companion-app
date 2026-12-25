/** 한 친구의 데이터를 열 수 없을 때: 그 방만 안내하고 삭제와 폴더 열기를 둔다. 나머지는 정상이다. */
import type { Room } from '../../../shared/rooms'

export function Broken({ room, onRemove }: { room: Room; onRemove: () => void }) {
  return (
    <div className="broken" role="alert">
      <p>{room.name || '이 친구'}의 데이터를 열 수 없어요. 다른 친구는 그대로 쓸 수 있어요.</p>
      <div className="row">
        <button type="button" onClick={() => void window.companion.rooms!.request({ op: 'folder', roomId: room.id })}>
          데이터 폴더 열기
        </button>
        <button type="button" className="danger" onClick={onRemove}>친구 삭제</button>
      </div>
    </div>
  )
}
