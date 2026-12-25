import { useCallback, useEffect, useState } from 'react'
import type { StudyRequest, StudyResults } from '../../../shared/ipc'

/** 서재 요청. 실패하면 안내 문구를 알리고 null. */
export async function ask<R extends StudyRequest>(
  request: R, onError: (message: string) => void,
): Promise<{ data: StudyResults[R['op']] } | null> {
  const result = await window.companion.study!.request(request)
  if (result.ok) return { data: result.data }
  onError(result.error.userMessage)
  return null
}

/** 바로 저장하는 줄(SettingRow의 save)에 맡기는 요청. 성공하면 null, 실패하면 이유. */
export async function attempt(request: StudyRequest): Promise<string | null> {
  const result = await window.companion.study!.request(request)
  return result.ok ? null : result.error.userMessage
}

/** 화면을 열 때와 연결이 바뀔 때 읽는다. */
export function useLoaded<R extends StudyRequest>(request: R, key: string | null, onError: (message: string) => void) {
  const [data, setData] = useState<StudyResults[R['op']] | null>(null)
  const reload = useCallback(async () => {
    if (!key) return
    const result = await ask(request, onError)
    if (result) setData(() => result.data)
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps -- 요청 객체는 화면마다 고정이다.
  useEffect(() => { void reload() }, [reload])
  return { data, setData, reload }
}
