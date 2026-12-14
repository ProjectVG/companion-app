/** 사진 크게 보기(screens.md 2절): Esc로 닫고 좌우 화살표로 넘긴다. 저장 단추는 없다. */
import { useEffect, useRef } from 'react'
import type { PackPhoto } from '../../../shared/ipc'

export function PhotoViewer({ photos, index, onIndex, onClose }: {
  photos: PackPhoto[]
  index: number
  onIndex: (index: number) => void
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => { if (!dialog.current!.open) dialog.current!.showModal() }, [])
  const photo = photos[index]!
  const step = (by: number) => onIndex(Math.min(photos.length - 1, Math.max(0, index + by)))
  return (
    <dialog ref={dialog} className="photo-viewer" aria-label="사진 크게 보기" onClose={onClose}
      onClick={(event) => { if (event.target === event.currentTarget) dialog.current!.close() }}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft') step(-1)
        if (event.key === 'ArrowRight') step(1)
      }}>
      <img src={photo.url} alt={photo.desc} draggable={false} />
      <p>
        {photos.length > 1 && <span>{index + 1} / {photos.length}</span>}
        <button type="button" autoFocus onClick={() => dialog.current!.close()}>닫기</button>
      </p>
    </dialog>
  )
}
