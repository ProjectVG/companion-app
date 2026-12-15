/** 통화 목록과 안 본 부재중 수. 통화 이벤트가 오면 다시 읽는다. */
import { useCallback, useEffect, useState } from 'react'
import type { CallEntry } from '../../../shared/call'

const SEEN = 'calls.seenAt'

export function useCalls(connected: boolean, viewing: boolean): { calls: CallEntry[]; missed: number } {
  const [calls, setCalls] = useState<CallEntry[]>([])
  const [seenAt, setSeenAt] = useState(() => Number(localStorage.getItem(SEEN) ?? 0))

  const refresh = useCallback(async () => {
    const result = await window.companion.call!.list()
    if (result.ok) setCalls(result.data)
  }, [])
  useEffect(() => {
    if (!connected) return
    void refresh()
    return window.companion.conv!.onEvents((events) => {
      if (events.some((event) => event.type.startsWith('call.'))) void refresh()
    })
  }, [connected, refresh])

  const newest = calls.reduce((latest, call) => (call.status === 'missed'
    ? Math.max(latest, Date.parse(call.at)) : latest), 0)
  useEffect(() => {
    if (!viewing || newest <= seenAt) return
    localStorage.setItem(SEEN, String(newest))
    setSeenAt(newest)
  }, [viewing, newest, seenAt])

  return { calls, missed: calls.filter((call) => call.status === 'missed' && Date.parse(call.at) > seenAt).length }
}
