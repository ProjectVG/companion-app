/**
 * 같이 있기 창의 수명(architecture.md 6.1): 부르기·돌려보내기, 자리·크기, 초대 세션(L9), 전체 화면에서 숨기기,
 * 입력칸 포커스, 우클릭 메뉴, 같이 하기 타이머. electron에 직접 기대지 않고 창과 화면은 밖에서 받는다.
 */
import type { EngineEvent } from '../../shared/engine-types'
import type { OverlayState } from '../../shared/ipc'
import type { EventHub } from '../hub/events'
import type { SettingsStore } from '../settings/app-settings'
import type { Store } from '../state/store'
import { clampScale, dragOverlay, placeOverlay, type Rect } from './geometry'

export interface OverlayWindow {
  setBounds(bounds: Rect): void
  getBounds(): Rect
  show(): void
  hide(): void
  close(): void
  /** 페이지를 새로 읽는다. 캔버스·WebGL·텍스처 캐시가 모두 새로 생긴다. */
  reload(): void
  setAlwaysOnTop(on: boolean): void
  /** 입력칸을 쓰는 동안만 포커스를 받는다. */
  setTyping(typing: boolean): void
}

export interface OverlayDeps {
  create(bounds: Rect, alwaysOnTop: boolean): OverlayWindow
  /** 작업 영역들. 첫 번째가 주 모니터. */
  areas(): Rect[]
  areaAt(point: { x: number; y: number }): Rect
  cursor(): { x: number; y: number }
  store: Store
  settings: SettingsStore
  hub: Pick<EventHub, 'control'>
  /** 꺼져 있던 음성 서버를 다시 띄운다. */
  opened(): void
  leaveMs?: number
}

export class OverlayController {
  private window: OverlayWindow | null = null
  private sessionId: string | null = null
  private grab: { x: number; y: number } | null = null
  private leaveTimer: NodeJS.Timeout | undefined
  private activityTimer: NodeJS.Timeout | undefined
  private starting: Promise<void> | null = null

  constructor(private readonly deps: OverlayDeps) {}

  get visible(): boolean {
    const state = this.deps.store.current.overlay
    return !!this.window && state.open && !state.suppressed
  }

  get isOpen(): boolean {
    return this.deps.store.current.overlay.open
  }

  open(options: { greet?: boolean } = { greet: true }): void {
    clearTimeout(this.leaveTimer)
    if (this.window) {
      this.publish({ open: true, leaving: '' })
      if (!this.deps.store.current.overlay.suppressed) this.window.show()
    } else {
      const { settings } = this.deps
      const { overlayPosition, overlayScale, overlayOnTop, overlayGreeted } = settings.current
      const bounds = placeOverlay(overlayPosition, overlayScale, this.deps.areas())
      this.window = this.deps.create(bounds, overlayOnTop)
      const greet = !!options.greet && !overlayGreeted
      if (greet) settings.update({ overlayGreeted: true })
      this.publish({ open: true, leaving: '', ...(greet ? { greet: this.deps.store.current.overlay.greet + 1 } : {}) })
      if (this.deps.store.current.overlay.suppressed) this.window.hide()
    }
    this.deps.opened()
    void this.join()
  }

  toggle(): void {
    if (this.isOpen && !this.deps.store.current.overlay.leaving) this.leave('bye')
    else this.open()
  }

  /** 인사하고 내려간다. */
  leave(reason: 'bye' | 'visit' = 'bye'): void {
    if (!this.window) return
    this.publish({ leaving: reason })
    void this.end()
    this.leaveTimer = setTimeout(() => this.hide(), this.deps.leaveMs ?? 1600)
  }

  /** 인사 없이 바로(Ctrl+Alt+H, 창 닫기). */
  hide(): void {
    clearTimeout(this.leaveTimer)
    const window = this.window
    this.window = null
    window?.close()
    this.closed()
  }

  /** 창이 밖에서 닫힌 경우도 여기로 온다. */
  closed(): void {
    this.window = null
    this.grab = null
    clearTimeout(this.activityTimer)
    void this.end()
    // 다음에 열 때 지난 인사·입력 요청이 다시 일어나지 않게 지운다.
    this.publish({ open: false, leaving: '', activity: 'idle', activityEndsAt: null, greet: 0, inputRequest: 0 })
  }

  setSuppressed(suppressed: boolean): void {
    if (suppressed === this.deps.store.current.overlay.suppressed) return
    this.publish({ suppressed })
    if (suppressed) this.window?.hide()
    else if (this.isOpen) this.window?.show()
  }

  setAppWatching(appWatching: boolean): void {
    this.publish({ appWatching })
  }

  /** 단축키·우클릭 "말 걸기". 숨어 있으면 불러낸다. */
  requestInput(): void {
    if (!this.isOpen) this.open()
    this.publish({ inputRequest: this.deps.store.current.overlay.inputRequest + 1 })
  }

  setTyping(typing: boolean): void {
    this.window?.setTyping(typing)
  }

  drag(phase: 'start' | 'move' | 'end'): void {
    const window = this.window
    if (!window) return
    const cursor = this.deps.cursor()
    if (phase === 'start') {
      const bounds = window.getBounds()
      this.grab = { x: cursor.x - bounds.x, y: cursor.y - bounds.y }
    } else if (this.grab) {
      const bounds = dragOverlay(cursor, this.grab, this.deps.settings.current.overlayScale, this.deps.areaAt(cursor))
      window.setBounds(bounds)
      if (phase === 'end') {
        this.grab = null
        this.deps.settings.update({ overlayPosition: { x: bounds.x, y: bounds.y } })
      }
    }
  }

  setScale(scale: number): void {
    const next = clampScale(scale)
    const { settings } = this.deps
    const bounds = this.window?.getBounds()
    settings.update({ overlayScale: next })
    if (bounds && this.window) {
      // 발 위치(아래 가운데)를 지키며 키운다.
      const size = placeOverlay({ x: bounds.x, y: bounds.y }, next, this.deps.areas())
      const moved = placeOverlay({ x: Math.round(bounds.x + (bounds.width - size.width) / 2),
        y: bounds.y + bounds.height - size.height }, next, this.deps.areas())
      this.window.setBounds(moved)
      settings.update({ overlayPosition: { x: moved.x, y: moved.y } })
    }
    this.publish({ scale: next })
  }

  /** 팩이 바뀌었다. 지난 인사·입력 요청이 다시 일어나지 않게 지우고 창 내용을 새로 읽는다. */
  packChanged(): void {
    if (!this.window) return
    this.publish({ greet: 0, inputRequest: 0 })
    this.window.reload()
  }

  /** 모니터 분리·해상도·배율 변경 뒤 보이는 곳으로. */
  reposition(): void {
    if (!this.window) return
    const { overlayPosition, overlayScale } = this.deps.settings.current
    const bounds = this.window.getBounds()
    this.window.setBounds(placeOverlay(overlayPosition ?? { x: bounds.x, y: bounds.y }, overlayScale, this.deps.areas()))
  }

  /** 설정 화면에서 바꾼 것을 창에 반영한다. */
  applySettings(): void {
    const current = this.deps.settings.current
    if (current.overlayScale !== this.deps.store.current.overlay.scale) this.setScale(current.overlayScale)
    this.window?.setAlwaysOnTop(current.overlayOnTop)
    this.publish({ scale: current.overlayScale, alwaysOnTop: current.overlayOnTop, outfit: current.overlayOutfit,
      volume: current.voiceVolume, speed: current.voiceSpeed })
  }

  /** 같이 집중하기·쉬기. */
  async activity(kind: 'focus' | 'rest' | 'idle', minutes: number): Promise<void> {
    await this.join()
    if (!this.sessionId) return
    clearTimeout(this.activityTimer)
    await this.deps.hub.control({ type: 'session.activity', session_id: this.sessionId, kind, minutes }, 'session.ack')
    const endsAt = kind === 'idle' ? null : new Date(Date.now() + minutes * 60_000).toISOString()
    this.publish({ activity: kind, activityEndsAt: endsAt })
    if (kind !== 'idle') this.activityTimer = setTimeout(() => void this.activity('idle', 0), minutes * 60_000)
  }

  /** 같이 있는 동안 보내는 말의 문맥(L4). */
  context(): Record<string, unknown> | undefined {
    const { activity } = this.deps.store.current.overlay
    return this.isOpen ? { activity } : undefined
  }

  onEvents(events: EngineEvent[]): void {
    for (const event of events) {
      // 방문을 시작해 엔진이 초대를 끝냈다.
      if (event.type === 'invite.ended' && this.sessionId && event.session_id === this.sessionId) {
        this.sessionId = null
        if (events.some((other) => other.type === 'visit.started')) this.leave('visit')
      }
      if (event.type === 'reply.completed' && this.isOpen) void this.readMood()
    }
  }

  /** 엔진이 다시 켜지면 초대를 새로 연다(앞 세션은 엔진이 닫았다). */
  engineReady(): void {
    this.sessionId = null
    if (this.isOpen) void this.join()
  }

  /** 전체 삭제처럼 세션이 없어야 하는 일 전에. */
  async end(): Promise<void> {
    await this.starting
    const id = this.sessionId
    this.sessionId = null
    if (id) await this.deps.hub.control({ type: 'session.end', session_id: id }, 'session.ack')
  }

  private join(): Promise<void> {
    if (this.sessionId || !this.isOpen) return Promise.resolve()
    this.starting ??= (async () => {
      try {
        const result = await this.deps.hub.control({ type: 'session.start', kind: 'invite' }, 'session.started')
        if (result.ok) this.sessionId = String(result.data.session_id)
      } finally {
        this.starting = null
      }
    })()
    return this.starting
  }

  private async readMood(): Promise<void> {
    const result = await this.deps.hub.control({ type: 'state.get' }, 'state')
    if (!result.ok) return
    const mood = (result.data.affect as { character_mood?: Record<string, { intensity: number }> } | undefined)?.character_mood
    const [top] = Object.entries(mood ?? {}).sort((a, b) => b[1].intensity - a[1].intensity)
    this.publish({ mood: top && top[1].intensity >= 0.15 ? top[0] : 'neutral' })
  }

  private publish(change: Partial<OverlayState>): void {
    this.deps.store.update('overlay', change)
  }
}
