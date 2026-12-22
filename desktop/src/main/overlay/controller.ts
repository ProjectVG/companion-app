/**
 * 같이 있기 창의 수명(architecture.md 6.1): 부르기·돌려보내기, 자리·크기, 초대 세션(L9), 전체 화면에서 숨기기,
 * 입력칸 포커스, 우클릭 메뉴, 같이 하기 타이머. electron에 직접 기대지 않고 창과 화면은 밖에서 받는다.
 */
import type { EngineEvent } from '../../shared/engine-types'
import type { OverlayCursor, OverlayState } from '../../shared/ipc'
import type { EventHub } from '../hub/events'
import type { SettingsStore } from '../settings/app-settings'
import type { Store } from '../state/store'
import type { WindowProbe } from '../system/windows'
import { clampScale, DOCK_OVERSHOOT, dockBounds, dockSide, edgeFree, dragOverlay, frontLedge, groundBounds, ledgeUnder, onGround,
  perchedBounds, placeOverlay, type Rect } from './geometry'

/** 커서를 렌더러에 알리는 주기. 시선과 머리가 따라가기에 충분하고 CPU는 거의 들지 않는다. */
const CURSOR_MS = 66
/** 앉은 창을 보는 주기: 가만히 있을 때와 움직이는 동안. */
const PERCH_IDLE_MS = 120
const PERCH_MOVING_MS = 16
const PERCH_MOVING_FOR = 500
/** 구석에서 얼굴을 내미는 거리(가장자리에서 DIP)와 거두는 거리. */
const PEEK_NEAR = 150
const PEEK_FAR = 320
const PEEK_HOLD_MS = 1400
/** 손 흔들고(1.5초) 아래로 내려가는(0.55초) 퇴장 연출이 끝나는 때. overlay.css의 값과 같아야 한다. */
export const LEAVE_MS = 2200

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
  /** 다른 프로그램의 창 위치(O3). 없으면 창 위에 앉지 않고 작업 표시줄 위에만 선다. */
  windows?: WindowProbe
  /** 커서를 오버레이 렌더러에 알린다(O1). */
  sendCursor?(cursor: OverlayCursor): void
  /** 시험에서 시계를 바꾼다. */
  now?(): number
}

type Perch = { id: number; offsetX: number; rect: Rect }

export class OverlayController {
  private window: OverlayWindow | null = null
  private sessionId: string | null = null
  private grab: { x: number; y: number } | null = null
  private leaveTimer: NodeJS.Timeout | undefined
  private activityTimer: NodeJS.Timeout | undefined
  private starting: Promise<void> | null = null
  /** 앉은 창. null이면 땅(작업 표시줄 위)이거나 허공에 놓은 자리다. */
  private perch: Perch | null = null
  private perchTimer: NodeJS.Timeout | undefined
  private movingUntil = 0
  private glideTimer: NodeJS.Timeout | undefined
  private cursorTimer: NodeJS.Timeout | undefined
  private lastCursor = { x: Number.NaN, y: Number.NaN, movedAt: 0, sentAt: 0 }
  private peekUntil = 0

  constructor(private readonly deps: OverlayDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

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
      let bounds = placeOverlay(overlayPosition, overlayScale, this.deps.areas())
      const dock = settings.current.overlayDock
      if (dock) bounds = dockBounds(dock, 'hidden', bounds, this.areaOf(bounds))
      this.window = this.deps.create(bounds, overlayOnTop)
      const greet = !!options.greet && !overlayGreeted
      if (greet) settings.update({ overlayGreeted: true })
      this.perch = null
      this.publish({ open: true, leaving: '', perch: onGround(bounds, this.areaOf(bounds)) ? 'taskbar' : 'none',
        dock, peek: false, ...(greet ? { greet: this.deps.store.current.overlay.greet + 1 } : {}) })
      if (this.deps.store.current.overlay.suppressed) this.window.hide()
    }
    this.startCursor()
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
    this.leaveTimer = setTimeout(() => this.hide(), this.deps.leaveMs ?? LEAVE_MS)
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
    this.perch = null
    clearTimeout(this.activityTimer)
    clearTimeout(this.perchTimer)
    clearTimeout(this.glideTimer)
    clearInterval(this.cursorTimer)
    this.cursorTimer = undefined
    void this.end()
    // 다음에 열 때 지난 인사·입력 요청이 다시 일어나지 않게 지운다.
    this.publish({ open: false, leaving: '', activity: 'idle', activityEndsAt: null, greet: 0, inputRequest: 0,
      perch: 'none', dock: '', peek: false })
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
      this.stopGlide()
      const bounds = window.getBounds()
      this.grab = { x: cursor.x - bounds.x, y: cursor.y - bounds.y }
      // 들어 올리면 앉은 자리와 숨은 자리에서 풀린다.
      this.releasePerch()
      if (this.deps.store.current.overlay.dock) {
        this.deps.settings.update({ overlayDock: '' })
        this.publish({ dock: '', peek: false })
      }
    } else if (this.grab) {
      const bounds = dragOverlay(cursor, this.grab, this.deps.settings.current.overlayScale, this.deps.areaAt(cursor), DOCK_OVERSHOOT)
      window.setBounds(bounds)
      if (phase === 'end') {
        this.grab = null
        this.settle(bounds)
      }
    }
  }

  /** 끌기를 놓은 자리: 구석 → 창 가장자리 → 작업 표시줄 위 → 허공 순서로 붙는다. */
  private settle(bounds: Rect): void {
    const area = this.areaOf(bounds)
    const side = dockSide(bounds, area)
    if (side && edgeFree(side, area, this.deps.areas())) return this.dock(side, bounds)
    const inside = this.clamp(bounds)
    const ledge = ledgeUnder(inside, this.ledges())
    if (ledge) {
      const next = perchedBounds(inside, ledge.rect, inside.x - ledge.rect.x)
      this.glide(next, 140)
      this.setPerch({ id: ledge.id, offsetX: next.x - ledge.rect.x, rect: ledge.rect })
      return this.rest(next)
    }
    this.glide(inside, inside.x === bounds.x && inside.y === bounds.y ? 0 : 120)
    this.perch = null
    this.publish({ perch: onGround(inside, area) ? 'taskbar' : 'none' })
    this.rest(inside)
  }

  private rest(bounds: Rect): void {
    this.deps.settings.update({ overlayPosition: { x: bounds.x, y: bounds.y } })
  }

  /** 작업 영역 안으로(좌우로 넘친 것을 되돌린다). */
  private clamp(bounds: Rect): Rect {
    return placeOverlay({ x: bounds.x, y: bounds.y }, this.deps.settings.current.overlayScale, this.deps.areas())
  }

  /** 메뉴 "앞 창 위에 앉기": 앞 창의 가장자리로 뛰어 올라간다. */
  perchOnFront(): boolean {
    const window = this.window
    if (!window || !this.deps.windows) return false
    const bounds = window.getBounds()
    const ledge = frontLedge(bounds, this.ledges(), this.areaOf(bounds))
    if (!ledge) return false
    this.releasePerch()
    this.undock()
    const next = perchedBounds(bounds, ledge.rect, ledge.rect.width / 2 - bounds.width / 2)
    this.glide(next, 520, 90, () => this.setPerch({ id: ledge.id, offsetX: next.x - ledge.rect.x, rect: ledge.rect }))
    this.rest(next)
    return true
  }

  /** 메뉴 "내려오기". */
  stepDown(): void {
    if (this.perch) this.fall()
  }

  /** 메뉴 "구석에 숨기기·나오기". */
  toggleDock(): void {
    const window = this.window
    if (!window) return
    const dock = this.deps.store.current.overlay.dock
    if (dock) return this.undock(true)
    const bounds = window.getBounds()
    const area = this.areaOf(bounds)
    const center = bounds.x + bounds.width / 2
    const areas = this.deps.areas()
    const near = center < area.x + area.width / 2 ? 'left' : 'right'
    const side = edgeFree(near, area, areas) ? near : edgeFree(near === 'left' ? 'right' : 'left', area, areas)
      ? (near === 'left' ? 'right' : 'left') : null
    if (!side) return
    this.releasePerch()
    this.dock(side, groundBounds(bounds, area))
  }

  private dock(side: 'left' | 'right', from: Rect): void {
    const window = this.window
    if (!window) return
    this.releasePerch()
    const inside = this.clamp(from)
    const area = this.areaOf(inside)
    this.deps.settings.update({ overlayDock: side, overlayPosition: { x: inside.x, y: inside.y } })
    this.publish({ dock: side, peek: false, perch: 'none' })
    this.peekUntil = 0
    this.glide(dockBounds(side, 'hidden', inside, area), 360)
  }

  /** 구석에서 나온다. 보이던 자리(안쪽)로 돌아온다. */
  private undock(animate = false): void {
    if (!this.deps.store.current.overlay.dock) return
    this.deps.settings.update({ overlayDock: '' })
    this.publish({ dock: '', peek: false })
    const window = this.window
    if (window && animate) {
      const saved = this.deps.settings.current.overlayPosition
      this.glide(this.clamp(saved ? { ...window.getBounds(), x: saved.x, y: saved.y } : window.getBounds()), 360)
    }
  }

  private setPerch(perch: Perch): void {
    this.perch = perch
    this.movingUntil = this.now() + PERCH_MOVING_FOR
    this.publish({ perch: 'window' })
    this.schedulePerch()
  }

  private releasePerch(): void {
    this.perch = null
    clearTimeout(this.perchTimer)
    if (this.deps.store.current.overlay.perch !== 'none') this.publish({ perch: 'none' })
  }

  private ledges() {
    return this.deps.windows?.list() ?? []
  }

  private areaOf(bounds: Rect): Rect {
    return this.deps.areaAt({ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 })
  }

  private schedulePerch(): void {
    clearTimeout(this.perchTimer)
    if (!this.perch) return
    const moving = this.now() < this.movingUntil
    this.perchTimer = setTimeout(() => this.followPerch(), moving ? PERCH_MOVING_MS : PERCH_IDLE_MS)
  }

  /** 앉은 창을 따라간다. 창이 사라지면 내려앉는다. */
  private followPerch(): void {
    const window = this.window
    const perch = this.perch
    if (!window || !perch || !this.deps.windows || this.grab) return this.schedulePerch()
    const rect = this.deps.windows.rectOf(perch.id)
    if (!rect) return this.fall()
    if (rect.x !== perch.rect.x || rect.y !== perch.rect.y || rect.width !== perch.rect.width) {
      perch.rect = rect
      this.movingUntil = this.now() + PERCH_MOVING_FOR
      if (!this.gliding) window.setBounds(perchedBounds(window.getBounds(), rect, perch.offsetX))
    }
    this.schedulePerch()
  }

  /** 앉은 창이 닫히거나 접혀서 아래로 떨어진다. */
  private fall(): void {
    const window = this.window
    if (!window) return
    this.perch = null
    clearTimeout(this.perchTimer)
    const bounds = window.getBounds()
    const area = this.areaOf(bounds)
    const ground = groundBounds(bounds, area)
    this.publish({ perch: 'falling' })
    const distance = ground.y - bounds.y
    // 가까울수록 짧게, 멀어도 0.7초를 넘지 않게. 마지막에 작게 한 번 튄다.
    const ms = Math.min(700, 180 + Math.sqrt(Math.max(0, distance)) * 14)
    this.glide(ground, ms, 0, () => {
      this.publish({ perch: 'taskbar' })
      this.rest(ground)
    }, 'fall')
  }

  private gliding = false
  private stopGlide(): void {
    clearTimeout(this.glideTimer)
    this.gliding = false
  }

  /**
   * 창을 `ms` 동안 옮긴다. arc는 위로 휘는 높이(뛰어오르기), fall은 떨어질 때의 가속과 작은 튕김.
   * 한 프레임(16ms)마다 setBounds를 부르는 동안만 돈다.
   */
  private glide(to: Rect, ms: number, arc = 0, done?: () => void, kind: 'ease' | 'fall' = 'ease'): void {
    const window = this.window
    this.stopGlide()
    if (!window) return
    const from = window.getBounds()
    if (ms <= 0 || (from.x === to.x && from.y === to.y && from.width === to.width)) {
      window.setBounds(to)
      return void done?.()
    }
    this.gliding = true
    const started = this.now()
    const step = () => {
      const t = Math.min(1, (this.now() - started) / ms)
      const u = kind === 'fall' ? t * t : 1 - (1 - t) ** 3
      const x = from.x + (to.x - from.x) * u
      const y = from.y + (to.y - from.y) * u - arc * 4 * t * (1 - t)
      window.setBounds({ x: Math.round(x), y: Math.round(y), width: to.width, height: to.height })
      if (t < 1) this.glideTimer = setTimeout(step, 16)
      else {
        this.gliding = false
        done?.()
      }
    }
    step()
  }

  /** 커서를 렌더러에 알리고, 구석에 숨은 동안은 얼굴을 내밀지 정한다. */
  private startCursor(): void {
    if (this.cursorTimer) return
    this.cursorTimer = setInterval(() => this.tickCursor(), CURSOR_MS)
    this.cursorTimer.unref?.()
  }

  private tickCursor(): void {
    const window = this.window
    if (!window || this.deps.store.current.overlay.suppressed) return
    const cursor = this.deps.cursor()
    const now = this.now()
    const last = this.lastCursor
    const moved = cursor.x !== last.x || cursor.y !== last.y
    if (moved) {
      last.x = cursor.x
      last.y = cursor.y
      last.movedAt = now
    }
    // 멈춰 있으면 1초에 한 번만 알린다(멈춘 시간이 쌓이는 것을 렌더러가 알도록).
    if (moved || now - last.sentAt >= 1000) {
      last.sentAt = now
      const bounds = window.getBounds()
      this.deps.sendCursor?.({ x: cursor.x - bounds.x, y: cursor.y - bounds.y, idleMs: now - last.movedAt })
    }
    this.tickPeek(cursor, now)
  }

  private tickPeek(cursor: { x: number; y: number }, now: number): void {
    const window = this.window
    const { dock, peek } = this.deps.store.current.overlay
    if (!window || !dock || this.grab || this.gliding) return
    const bounds = window.getBounds()
    const area = this.areaOf(bounds)
    const edge = dock === 'right' ? area.x + area.width : area.x
    const distance = Math.abs(cursor.x - edge)
    const band = cursor.y >= bounds.y + bounds.height * 0.1 && cursor.y <= bounds.y + bounds.height + 30
    const want = peek ? distance <= PEEK_FAR && band : distance <= PEEK_NEAR && band
    if (want) this.peekUntil = now + PEEK_HOLD_MS
    const next = want || now < this.peekUntil
    if (next === peek) return
    this.publish({ peek: next })
    this.glide(dockBounds(dock, next ? 'peek' : 'hidden', bounds, area), next ? 320 : 420)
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
      const dock = this.deps.store.current.overlay.dock
      const placed = this.perch ? perchedBounds(moved, this.perch.rect, this.perch.offsetX)
        : dock ? dockBounds(dock, 'hidden', moved, this.areaOf(moved)) : moved
      this.window.setBounds(placed)
      if (this.perch) this.perch.offsetX = placed.x - this.perch.rect.x
      if (!dock) settings.update({ overlayPosition: { x: placed.x, y: placed.y } })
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
    const placed = placeOverlay(overlayPosition ?? { x: bounds.x, y: bounds.y }, overlayScale, this.deps.areas())
    const dock = this.deps.store.current.overlay.dock
    this.stopGlide()
    this.window.setBounds(dock ? dockBounds(dock, 'hidden', placed, this.areaOf(placed)) : placed)
    // 모니터가 바뀌면 앉은 창과의 관계도 새로 본다: 땅 위가 아니면 허공에 둔다.
    this.perch = null
    this.publish({ perch: dock ? 'none' : onGround(placed, this.areaOf(placed)) ? 'taskbar' : 'none', peek: false })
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
