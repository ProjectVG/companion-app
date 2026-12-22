import { useEffect, useState } from 'react'
import type { CompanionApi, MainState, Patch } from '../../shared/ipc'

declare global {
  interface Window {
    companion: CompanionApi
  }
}

/** main 상태의 읽기 전용 사본. 구독을 먼저 걸고 스냅샷을 받아 그 뒤 변경만 덧붙인다. */
export function useMainState(): MainState | null {
  const [state, setState] = useState<MainState | null>(null)
  useEffect(() => {
    let rev = -1
    let current: MainState | null = null
    const early: Patch[] = []
    const apply = (patch: Patch) => {
      if (!current || patch.rev <= rev) return
      rev = patch.rev
      for (const op of patch.ops) current = { ...current, [op.path.slice(1)]: op.value } as MainState
      setState(current)
    }
    const off = window.companion.state.onPatch((patch) => (current ? apply(patch) : early.push(patch)))
    void window.companion.state.snapshot().then((result) => {
      if (!result.ok) return
      rev = result.data.rev
      current = result.data.state
      setState(current)
      early.forEach(apply)
    })
    return off
  }, [])
  return state
}
