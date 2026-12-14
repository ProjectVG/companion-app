/** main 상태의 단일 원본. 바뀐 최상위 키만 JSON Patch로 알린다. */
import type { MainState, Patch, Snapshot } from '../../shared/ipc'

export const initialState = (): MainState => ({
  engine: { phase: 'stopped', memoryReady: false, sessionEpoch: null },
  conversation: { lastSeq: 0, connected: false, typing: false },
})

export class Store {
  private state = initialState()
  private rev = 0

  constructor(private readonly publish: (patch: Patch) => void) {}

  get current(): Readonly<MainState> {
    return this.state
  }

  snapshot(): Snapshot {
    return { rev: this.rev, state: structuredClone(this.state) }
  }

  update<K extends keyof MainState>(key: K, change: Partial<MainState[K]>): void {
    const next = { ...this.state[key], ...change }
    if (JSON.stringify(next) === JSON.stringify(this.state[key])) return
    this.state = { ...this.state, [key]: next }
    this.rev += 1
    this.publish({ rev: this.rev, ops: [{ op: 'replace', path: `/${key}`, value: next }] })
  }
}
