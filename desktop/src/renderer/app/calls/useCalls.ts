/** 통화 목록과 안 본 부재중 수. 통화 이벤트가 오거나 이어진 친구가 바뀌면 다시 읽는다. */
import { useCallback, useEffect, useState } from 'react'
import type { CallEntry, CallList } from '../../../shared/call'

const SEEN = 'calls.seenAt'

export interface CallHistory {
  /** 아직 한 번도 읽지 못했으면 null. "통화한 적이 없어요"와 구별한다. */
  calls: CallEntry[] | null
  /** 기록을 읽지 못한 친구. */
  unread: string[]
  /** 모두 읽지 못한 이유. */
  error: string
  missed: number
  refresh: () => void
}

/** connected는 이어진 방들. 비어 있으면 읽지 않는다. */
export function useCalls(connected: string, viewing: boolean): CallHistory {
  const [list, setList] = useState<CallList | null>(null)
  const [error, setError] = useState('')
  const [seenAt, setSeenAt] = useState(() => Number(localStorage.getItem(SEEN) ?? 0))

  const refresh = useCallback(async () => {
    const result = await window.companion.call!.list()
    if (result.ok) setList(result.data)
    setError(result.ok ? '' : result.error.userMessage)
  }, [])
  useEffect(() => {
    if (!connected) return
    void refresh()
    return window.companion.conv!.onEvents((events) => {
      if (events.some((event) => event.type.startsWith('call.'))) void refresh()
    })
  }, [connected, refresh])

  const calls = list?.calls ?? []
  const newest = calls.reduce((latest, call) => (call.status === 'missed'
    ? Math.max(latest, Date.parse(call.at)) : latest), 0)
  useEffect(() => {
    if (!viewing || newest <= seenAt) return
    localStorage.setItem(SEEN, String(newest))
    setSeenAt(newest)
  }, [viewing, newest, seenAt])

  return { calls: list?.calls ?? null, unread: list?.unread ?? [], error, refresh: () => void refresh(),
    missed: calls.filter((call) => call.status === 'missed' && Date.parse(call.at) > seenAt).length }
}
