/** 바꾸면 바로 저장하는 줄의 결과. 저장하면 잠깐 "저장됨", 실패하면 이유를 남긴다. */
import { useCallback, useEffect, useRef, useState } from 'react'

/** 저장을 맡긴다. 일은 성공하면 null, 실패하면 이유를 돌려준다. 저장됐으면 true.
    quiet는 실패만 보인다: 폴더를 여는 것처럼 저장이 아니거나, 고르는 창을 그냥 닫아도 성공으로 돌아오는 일. */
export type Save = (job: Promise<string | null>, quiet?: boolean) => Promise<boolean>

const SHOWN_MS = 2000

export function useSave(): { saved: boolean; error: string; save: Save } {
  const [result, setResult] = useState({ saved: false, error: '' })
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const latest = useRef(0)
  useEffect(() => () => clearTimeout(timer.current), [])
  const save = useCallback<Save>(async (job, quiet = false) => {
    const turn = ++latest.current
    const error = await job
    // 잇달아 바꾸면 마지막 것의 결과만 보인다.
    if (turn === latest.current) {
      clearTimeout(timer.current)
      setResult({ saved: error === null && !quiet, error: error ?? '' })
      if (error === null) timer.current = setTimeout(() => setResult({ saved: false, error: '' }), SHOWN_MS)
    }
    return error === null
  }, [])
  return { ...result, save }
}
