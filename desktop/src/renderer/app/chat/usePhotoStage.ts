/**
 * 보내기 전에 고른 사진. ChatScreen은 방마다 하나씩 떠 있으므로 방 사이에 섞이지 않는다.
 * 파일은 아직 아무 데도 쓰지 않는다. 앱을 닫으면 사라진다.
 */
import { useEffect, useRef, useState } from 'react'
import { MAX_PHOTOS } from '../../../shared/photo'
import { PHOTO_PROBLEMS, preparePhoto, type StagedPhoto } from './photoPrep'

export const NO_AI = 'AI를 연결하면 사진을 보낼 수 있어요.'

export function usePhotoStage(available: boolean) {
  const [photos, setPhotos] = useState<StagedPhoto[]>([])
  const [preparing, setPreparing] = useState(0)
  const [problem, setProblem] = useState('')
  // 읽는 동안 더 고를 수 있어, 남은 자리는 화면 상태가 아니라 여기서 센다.
  const held = useRef(0)
  const kept = useRef(photos)
  kept.current = photos
  useEffect(() => () => kept.current.forEach((photo) => URL.revokeObjectURL(photo.url)), [])

  async function add(files: File[]) {
    if (files.length === 0) return
    if (!available) return setProblem(NO_AI)
    const room = MAX_PHOTOS - held.current
    const picked = files.slice(0, Math.max(0, room))
    setProblem(files.length > picked.length ? PHOTO_PROBLEMS.many : '')
    held.current += picked.length
    setPreparing((count) => count + picked.length)
    for (const file of picked) {
      const result = await preparePhoto(file)
      setPreparing((count) => count - 1)
      if (typeof result === 'string') {
        held.current -= 1
        setProblem(PHOTO_PROBLEMS[result])
      } else {
        setPhotos((list) => [...list, result])
      }
    }
  }

  function remove(id: string) {
    const gone = photos.find((photo) => photo.id === id)
    if (!gone) return
    URL.revokeObjectURL(gone.url)
    held.current -= 1
    setProblem('')
    setPhotos((list) => list.filter((photo) => photo.id !== id))
  }

  /** 보내기로 넘긴다. 미리보기 주소는 받는 쪽이 놓는다. */
  function take(): StagedPhoto[] {
    const taken = photos
    held.current -= taken.length
    setProblem('')
    setPhotos([])
    return taken
  }

  return { photos, preparing: preparing > 0, problem, available, add, remove, take, explain: () => setProblem(NO_AI) }
}

export type PhotoStage = ReturnType<typeof usePhotoStage>
