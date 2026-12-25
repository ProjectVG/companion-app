/** 같이 있기 창: 캐릭터(층 합성), 말풍선, 입력칸, 목소리(screens.md 6절, m2-overlay-design.md 2절). */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { EngineDelta, EngineEvent } from '../../shared/engine-types'
import type { MainState, OverlayConfig, OverlayCursor } from '../../shared/ipc'
import { Player } from '../audio/player'
import type { AvatarRenderer } from '../character/contract'
import { PRIMARY_ROOM, primaryRoom } from '../../shared/rooms'
import { Director, type DirectorInput, type EffectKind } from '../character/director'
import { partsFor } from '../character/parts'
import { useMainState } from '../shared/useCompanion'
import { Effects, FX_MS, type Fx } from './Effects'
import { loadCubismCore } from './core'
import { MIN_SIDE_WIDTH, bubbleTop, maxHeightFor, placeBubble, scrollFor, sideRoom, textRoom, visibleHeight } from './bubble-layout'
import { SentenceFeeder } from './sentences'
import { TalkButton } from './TalkButton'
import { Speaker, visibleChars, type Bubble } from './speaker'
import type { EmbeddedStage } from './stage'

const DRAG_PX = 5
/** 글이 나오는 속도의 기준(초당 글자). 소리 길이를 알게 되면 그에 맞춰 고친다. */
const VOICE_CPS = 8
const FPS_ACTIVE = 60
const FPS_IDLE = 30
/** 구석에 숨어 있는 동안(거의 안 보인다). */
const FPS_HIDDEN = 12
/** 움직임이 멎은 뒤 이만큼(ms) 지나야 프레임 수를 낮춘다. */
const CALM_MS = 1500
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
const HINT = '두 번 누르면 말을 걸 수 있어요 · Ctrl+Alt+Space'

interface Failure {
  turnId: string
  attempt: number
  needsSettings: boolean
}

/** 말풍선 글(p)의 보이는 높이(--vh)를 지금 레이아웃으로 다시 재고 밀어 올림·옅어짐을 맞춘다. 글이 나올 때와 폭이 바뀔 때마다 부른다. */
function fitText(p: HTMLElement): void {
  const flow = p.querySelector('.flow') as HTMLElement | null
  const rest = p.querySelector('.rest') as HTMLElement | null
  if (!flow) return
  const pTop = p.getBoundingClientRect().top - p.scrollTop
  const rects = rest?.getClientRects()
  const first = rects && rects.length && rest?.textContent ? rects[0] : null
  const lineHeight = parseFloat(getComputedStyle(p).lineHeight) || 22
  const visible = visibleHeight(flow.offsetHeight, first ? { bottom: first.bottom - pTop, height: first.height } : null, lineHeight)
  p.style.setProperty('--vh', `${visible.toFixed(1)}px`)
  const max = parseFloat(p.style.getPropertyValue('--maxh'))
  const shift = Number.isFinite(max) ? scrollFor(visible, max) : 0
  p.scrollTop = shift
  const box = p.parentElement
  if (box) { if (shift > 0) box.dataset.clipped = ''; else delete box.dataset.clipped }
}

/**
 * 목소리에 맞춰 글이 나온다. 안 보이는 글도 자리를 차지해 폭은 처음부터 정해지고,
 * 높이는 나온 글만큼만 부드럽게 자란다(--vh). 최대 높이(--maxh)를 넘으면 앞부분이 위로 밀려 올라간다.
 * 글은 절대 줄임표로 자르지 않는다.
 */
function TypedText({ bubble }: { bubble: Bubble }) {
  const [shown, setShown] = useState(() => visibleChars(bubble, performance.now()))
  const flow = useRef<HTMLSpanElement>(null)
  const rest = useRef<HTMLSpanElement>(null)
  const fit = () => { if (flow.current?.parentElement) fitText(flow.current.parentElement) }
  useLayoutEffect(fit)
  // 말풍선 폭이 바뀌어(옆으로 옮겨 가는 등) 글 높이가 달라지면 다시 맞춘다.
  useEffect(() => {
    if (!flow.current || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(fit)
    observer.observe(flow.current)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    if (!bubble.reveal || reducedMotion()) return setShown(bubble.text.length)
    let frame = 0
    const tick = () => {
      const count = visibleChars(bubble, performance.now())
      setShown(count)
      if (count < bubble.text.length) frame = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(frame)
  }, [bubble])
  return <span className="flow" ref={flow}>{bubble.text.slice(0, shown)}<span className="rest" ref={rest}>{bubble.text.slice(shown)}</span></span>
}

export function Overlay() {
  const state = useMainState()
  const canvas = useRef<HTMLCanvasElement>(null)
  const stage = useRef<(AvatarRenderer & Partial<EmbeddedStage>) | null>(null)
  const director = useRef<Director | null>(null)
  const player = useRef(new Player())
  const speaker = useRef<Speaker | null>(null)
  const latest = useRef<MainState | null>(null)
  /** 창 기준 커서(CSS px). 메인이 창 밖 커서도 알려 준다. at은 받은 때(ms). */
  const cursor = useRef<(OverlayCursor & { at: number }) | null>(null)
  const override = useRef<Partial<DirectorInput>>({})
  const lastParams = useRef<Record<string, number>>({})
  const bubbleBox = useRef<HTMLDivElement>(null)
  const shadow = useRef<HTMLDivElement>(null)
  const fxLayer = useRef<HTMLDivElement>(null)
  const view = useRef({ dock: '' as MainState['overlay']['dock'], peek: false, perch: 'none' as MainState['overlay']['perch'],
    fps: FPS_ACTIVE, speed: 1, box: null as HTMLElement | null, shape: '', mode: 'above' as 'above' | 'l' | 'r', talkAt: -Infinity, talkShown: false, activeAt: 0 })
  const flap = useRef({ until: 0 })
  const press = useRef<{ x: number; y: number; dragging: boolean } | null>(null)
  const flags = useRef({ typing: false, thinking: false })
  const input = useRef<HTMLTextAreaElement>(null)

  const [config, setConfig] = useState<OverlayConfig | null>(null)
  const [bubble, setBubble] = useState<Bubble | null>(null)
  const [effects, setEffects] = useState<Fx[]>([])
  const [talkShown, setTalkShown] = useState(false)
  /** 캐릭터가 그려질 준비가 됐다. 이때부터 등장 연출이 시작된다. */
  const [ready, setReady] = useState(false)
  const [notice, setNotice] = useState('')
  const [failure, setFailure] = useState<Failure | null>(null)
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [followUp, setFollowUp] = useState(false)
  latest.current = state

  speaker.current ??= new Speaker({
    voiceReady: () => latest.current?.voice.phase === 'ready',
    sound: (text, onStart, onLength) => sound(text, onStart, onLength),
    stopSound: () => {
      void window.companion.voice!.stop()
      player.current.stop()
      cancelSound.current?.()
    },
    flap: (ms) => { flap.current.until = performance.now() + ms },
    show: setBubble,
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    pace: () => (reducedMotion() ? 0 : VOICE_CPS * view.current.speed),
    now: () => performance.now(),
  })

  const cancelSound = useRef<(() => void) | null>(null)
  function sound(text: string, onStart: () => void, onLength?: (seconds: number) => void): Promise<boolean> {
    const streamId = crypto.randomUUID()
    const audio = player.current
    audio.volume = latest.current?.overlay.volume ?? 0.8
    audio.speed = latest.current?.overlay.speed ?? 1
    audio.begin()
    return new Promise((resolve) => {
      let started = false
      const finish = (ok: boolean) => {
        clearTimeout(stall)
        offChunk()
        offEnd()
        cancelSound.current = null
        resolve(ok)
      }
      const offChunk = window.companion.voice!.onChunk((chunk) => {
        if (chunk.streamId !== streamId) return
        audio.push(chunk.pcm)
        if (!started) {
          started = true
          onStart()
        }
      })
      const offEnd = window.companion.voice!.onEnd((end) => {
        if (end.streamId !== streamId) return
        offChunk()
        offEnd()
        // 소리가 다 도착했다: 글이 소리가 끝날 때 함께 끝나게 속도를 고친다.
        if (started) onLength?.(audio.position().duration)
        void audio.finished().then(() => finish(started && !end.error))
      })
      // 목소리가 거절하거나 아무 소리도 안 보내면 영영 기다리지 않는다(대화가 막힌다).
      const stall = setTimeout(() => { if (!started) { void window.companion.voice!.stop(); finish(false) } }, 15_000)
      cancelSound.current = () => finish(false)
      void window.companion.voice!.say(streamId, text).then((result) => { if (!result.ok) finish(false) }, () => finish(false))
    })
  }

  /** 그림자가 발치에 놓이게 한다. 크기가 바뀔 때마다. */
  function place(): void {
    const layout = stage.current?.layout?.()
    const box = shadow.current
    if (!layout || !box) return
    box.style.setProperty('--fx', `${layout.feet.x.toFixed(1)}px`)
    box.style.setProperty('--fy', `${layout.feet.y.toFixed(1)}px`)
    box.style.setProperty('--fw', `${(layout.width * 0.95).toFixed(1)}px`)
    const fx = fxLayer.current
    if (fx) {
      // 머리가 오른쪽 끝에 가까우면 효과를 왼쪽에 둔다.
      const side = layout.head.x + layout.width * 0.5 + 44 > window.innerWidth ? -1 : 1
      fx.style.setProperty('--hx', `${layout.head.x.toFixed(1)}px`)
      fx.style.setProperty('--hy', `${layout.head.y.toFixed(1)}px`)
      fx.style.setProperty('--hw', `${layout.width.toFixed(1)}px`)
      fx.style.setProperty('--sd', String(side))
    }
  }

  const fxCount = useRef(0)
  function showEffect(kind: EffectKind): void {
    const id = ++fxCount.current
    place()
    setEffects((list) => [...list.filter((item) => item.kind !== kind), { id, kind }])
    setTimeout(() => setEffects((list) => list.filter((item) => item.id !== id)), FX_MS[kind])
  }

  /** 머리 기준 커서 방향(-1..1)과 멈춘 시간(초). 커서를 모르면 null. */
  function lookAt(): { pointer: { x: number; y: number }; idle: number } | null {
    const point = cursor.current
    const layout = stage.current?.layout?.()
    if (!point || !layout) return null
    // 머리에서 창 너비의 절반만큼 떨어지면 끝까지 돌아본다. 곡선을 둬 가까울 때는 부드럽게 따른다.
    const soft = (value: number) => Math.sign(value) * Math.min(1, Math.abs(value)) ** 0.85
    const x = soft((point.x - layout.head.x) / (window.innerWidth * 0.5))
    const y = soft((layout.head.y - point.y) / (window.innerHeight * 0.45))
    return { pointer: { x, y }, idle: (point.idleMs + (performance.now() - point.at)) / 1000 }
  }

  /** 이 창이 놓인 화면의 작업 영역(창 기준 좌표). 알 수 없으면 창 전체. */
  function visibleArea(): { l: number; t: number; r: number; b: number } {
    const screenInfo = window.screen as Screen & { availLeft?: number; availTop?: number }
    const l = (screenInfo.availLeft ?? 0) - window.screenX
    const t = (screenInfo.availTop ?? 0) - window.screenY
    const r = l + screenInfo.availWidth
    const b = t + screenInfo.availHeight
    return [l, t, r, b].every(Number.isFinite) ? { l, t, r, b } : { l: 0, t: 0, r: window.innerWidth, b: window.innerHeight }
  }

  /**
   * 말풍선은 언제나 작업 영역 안에 있다. 보통은 머리 위에서 따라다니고(꼬리가 머리를 가리킨다),
   * 오른쪽·왼쪽 끝이면 안쪽으로 밀리며 꼬리만 머리를 가리킨다. 위가 모자라면 캐릭터 옆으로 간다.
   */
  function follow(headX: number): void {
    const box = bubbleBox.current
    const layout = stage.current?.layout?.()
    if (!box || !layout) return
    const state = view.current
    if (state.box !== box) Object.assign(state, { box, shape: '', mode: 'above' })
    const sway = (headX / 30) * layout.width * 0.1
    const head = layout.head.x + sway
    const area = visibleArea()
    const margin = 10
    const lo = Math.max(0, area.l) + margin
    const hi = Math.min(window.innerWidth, area.r) - margin
    const topLimit = Math.max(8, area.t + margin)
    const bottomLimit = Math.min(window.innerHeight, area.b) - margin
    const body = layout.width / 2
    const headTop = layout.feet.y - (layout.feet.y - layout.head.y) / 0.86
    // 글은 자르지 않는다. 최대 높이(머리 위 빈 자리)를 넘으면 앞부분이 위로 밀려 올라가고 위쪽이 옅어진다.
    const text = box.querySelector('p')
    const hasLink = !!box.querySelector('.link')
    const lineHeight = (text && parseFloat(getComputedStyle(text).lineHeight)) || 27
    const setMax = (max: number) => {
      if (!text) return
      if (box.dataset.maxh !== max.toFixed(0)) box.dataset.maxh = max.toFixed(0)
      text.style.setProperty('--maxh', `${max.toFixed(0)}px`)
      const visible = parseFloat(text.style.getPropertyValue('--vh'))
      const shift = Number.isFinite(visible) ? scrollFor(visible, max) : 0
      text.scrollTop = shift
      if (shift > 0) box.dataset.clipped = ''
      else delete box.dataset.clipped
    }
    const measure = (maxWidth: number) => {
      box.style.maxWidth = `${Math.max(120, Math.min(320, maxWidth)).toFixed(0)}px`
      return { w: box.offsetWidth, h: box.offsetHeight }
    }
    const room = textRoom(headTop, topLimit, hasLink)
    const flow = text?.querySelector('.flow') as HTMLElement | null
    // 최대 높이는 자리를 정한 뒤 한 번만 쓴다. 중간 값을 쓰고 레이아웃을 읽으면 높이 전환이 프레임마다 다시 시작돼 목표에 닿지 못한다.
    let { w } = measure(hi - lo)
    const needAbove = flow ? flow.offsetHeight : 0
    // 머리 위에 글이 다 안 들어가면 캐릭터 옆(넓은 쪽)에 최대폭으로 둔다. 옆에도 안 되면 위에서 앞부분이 밀려 올라간다.
    let mode: 'above' | 'l' | 'r' = 'above'
    if (needAbove > room - (state.mode === 'above' ? 0 : 16)) {
      const right = hi - (head + body * 0.6) - 14
      const left = head - body * 0.6 - 14 - lo
      const dir = right >= left ? 'r' : 'l'
      const width = Math.max(right, left)
      const sideMax = sideRoom(topLimit, bottomLimit, hasLink)
      let need = Infinity
      if (width >= MIN_SIDE_WIDTH) {
        measure(width)
        need = flow ? flow.offsetHeight : 0
      }
      mode = placeBubble({ needAbove, room, wasSide: state.mode !== 'above', side: { dir, width, need, room: sideMax } })
      ;({ w } = measure(mode === 'above' ? hi - lo : width))
    }
    if (text) fitText(text) // 폭이 바뀐 뒤의 글 높이로 보이는 높이를 다시 잰다
    setMax(maxHeightFor(mode, room, sideRoom(topLimit, bottomLimit, hasLink), lineHeight))
    const h = box.offsetHeight
    state.mode = mode

    let x: number
    let y: number
    let tail: number
    if (mode === 'above') {
      x = Math.min(Math.max(head - w / 2, lo), Math.max(lo, hi - w))
      y = bubbleTop(headTop, h, topLimit)
      tail = Math.min(Math.max(head - x, 22), Math.max(22, w - 22))
    } else {
      x = mode === 'r' ? head + body * 0.6 + 14 : head - body * 0.6 - 14 - w
      y = Math.min(Math.max(layout.head.y - h / 2, topLimit), Math.max(topLimit, bottomLimit - h))
      tail = Math.min(Math.max(layout.head.y - y, 18), Math.max(18, h - 18))
    }
    // 값이 바뀔 때만 쓴다(말풍선이 새로 생기면 요소가 바뀌어 다시 쓴다).
    const shape = `${mode}|${Math.round(x * 2)}|${Math.round(y * 2)}|${Math.round(tail * 2)}|${w}`
    if (shape === state.shape) return
    state.shape = shape
    box.style.setProperty('--bx', `${x.toFixed(1)}px`)
    box.style.setProperty('--by', `${(y - 8).toFixed(1)}px`)
    box.style.setProperty('--tail', `${tail.toFixed(1)}px`)
    if (mode === 'above') {
      delete box.dataset.side
      // 꼬리가 가장자리에 붙으면 그쪽 모서리를 4px로(디자인 시스템 4절).
      if (tail < 34) box.dataset.edge = 'l'
      else if (tail > w - 34) box.dataset.edge = 'r'
      else delete box.dataset.edge
    } else {
      box.dataset.side = mode
      delete box.dataset.edge
    }
  }

  /** 마우스를 캐릭터나 버튼 가까이 가져갔을 때만 "누르고 말하기"를 보인다. 벗어나도 잠깐 머문다. */
  function hoverTalk(now: number): void {
    const point = cursor.current
    const layout = stage.current?.layout?.()
    const state = view.current
    if (point && layout && !press.current) {
      const headTop = layout.feet.y - (layout.feet.y - layout.head.y) / 0.86
      const half = layout.width / 2 + 28
      let near = Math.abs(point.x - layout.feet.x) <= half && point.y >= headTop - 8 && point.y <= layout.feet.y + 28
      const button = document.querySelector('.talk')?.getBoundingClientRect()
      if (!near && state.talkShown && button) {
        near = point.x >= button.left - 10 && point.x <= button.right + 10 && point.y >= button.top - 10 && point.y <= button.bottom + 10
      }
      if (near) state.talkAt = now
    }
    const shown = now - state.talkAt < 700
    if (shown !== state.talkShown) {
      state.talkShown = shown
      setTalkShown(shown)
    }
  }

  /** 움직이는 동안 60fps, 가만히 있으면 30, 구석에 숨어 있으면 12(O9). */
  function tune(active: boolean, hidden: boolean): void {
    const state = view.current
    const now = performance.now()
    if (active) state.activeAt = now
    // 올릴 때는 바로, 내릴 때는 1.5초 가만히 있은 뒤(깜빡임 같은 짧은 움직임에 60과 30을 오가지 않게).
    const fps = hidden ? FPS_HIDDEN : active || now - state.activeAt < CALM_MS ? FPS_ACTIVE : FPS_IDLE
    if (fps === view.current.fps) return
    view.current.fps = fps
    stage.current?.setFps?.(fps)
  }

  // 설정은 한 번만 읽는다. 팩이 바뀌면 메인이 이 페이지를 새로 읽는다(같은 캔버스에는 무대를 다시 만들 수 없다).
  useEffect(() => {
    void window.companion.overlay!.config().then((result) => { if (result.ok) setConfig(result.data) })
  }, [])

  const modelUrl = config?.modelUrl ?? null
  useEffect(() => {
    if (!config) return
    if (!modelUrl) {
      setNotice('캐릭터 팩이 없어요. 설정 > 목소리·팩에서 골라 주세요.')
      setReady(true)
      return
    }
    let cancelled = false
    let offResize = () => {}
    director.current = new Director({ map: config.avatarMap ?? undefined, onEffect: showEffect })
    void (async () => {
      try {
        await loadCubismCore()
        const { startStage } = await import('./stage')
        const renderer = await startStage(canvas.current!, modelUrl, {
          mode: 'overlay',
          map: config.avatarMap,
          domHit: (x, y) => !!document.elementFromPoint(x, y)?.closest('[data-hit]'),
          pressed: () => !!press.current,
          frame: (dt) => {
            const now = latest.current
            const speaking = !!speaker.current?.speaking
            const level = player.current.level()
            // 소리가 없으면 음절처럼 여닫는다.
            const mouth = level > 0 ? level
              : performance.now() < flap.current.until ? Math.abs(Math.sin(performance.now() / 90)) * 0.6 : 0
            const { dock, peek, perch } = view.current
            const hidden = !!dock && !peek
            const gaze = hidden ? null : lookAt()
            const input: DirectorInput = {
              activity: (now && primaryRoom(now).presence)?.activity ?? 'day_off',
              mood: now?.overlay.mood ?? 'neutral',
              together: now?.overlay.activity ?? 'idle',
              listening: flags.current.typing || now?.call.phase === 'active',
              thinking: flags.current.thinking && !speaking,
              speaking, mouth, pointer: gaze?.pointer ?? null, pointerIdle: gaze?.idle,
              perch, dock, peeking: peek,
              ...override.current,
            }
            const params = director.current!.update(dt, input)
            lastParams.current = params
            follow(params.head_x ?? 0)
            hoverTalk(performance.now())
            tune(director.current!.busy || !!press.current || performance.now() < flap.current.until, hidden)
            return params
          },
        })
        if (cancelled) return renderer.dispose()
        stage.current = renderer
        setNotice('')
        setReady(true)
        place()
        window.addEventListener('resize', place)
        offResize = () => window.removeEventListener('resize', place)
        // 올라온 뒤 가볍게 고개를 끄덕여 인사한다.
        director.current?.react('nod', 0.9)
      } catch (error) {
        console.error('overlay_stage_failed', error)
        setNotice('캐릭터를 불러오지 못했어요.')
        setReady(true)
      }
    })()
    return () => {
      cancelled = true
      offResize()
      stage.current?.dispose()
      stage.current = null
    }
  }, [config, modelUrl])

  // 커서(O1): 메인이 낮은 빈도로 창 밖 커서까지 알려 준다.
  useEffect(() => window.companion.overlay!.onCursor((point) => {
    cursor.current = { ...point, at: performance.now() }
  }), [])

  // 렌더 루프가 읽는 값. 구석·앉은 자리·말 속도.
  const dock = state?.overlay.dock ?? ''
  const peek = !!state?.overlay.peek
  const perch = state?.overlay.perch ?? 'none'
  view.current.dock = dock
  view.current.peek = peek
  view.current.perch = perch
  view.current.speed = state?.overlay.speed ?? 1

  // 시험·실측용: 연출 입력을 덮고 반응을 일으킨다. 권한이 있는 기능은 담지 않는다.
  useEffect(() => {
    window.__overlayProbe = {
      override: (value) => { override.current = value },
      react: (kind) => director.current?.react(kind, 0) ?? null,
      expression: () => ({ name: director.current?.lastExpression ?? '', sleepiness: director.current?.sleepiness ?? 0 }),
      params: () => lastParams.current,
      say: (text) => speaker.current?.say(`probe-${Date.now()}`, text),
      layout: () => stage.current?.layout?.() ?? null,
    }
    return () => { delete window.__overlayProbe }
  }, [])

  // 옷과 소품.
  const outfit = state?.overlay.outfit === 'auto' ? primaryRoom(state).presence?.outfit : state?.overlay.outfit
  const props = (state && primaryRoom(state).presence)?.props.join(',') ?? ''
  const reading = state?.overlay.activity === 'focus'
  useEffect(() => {
    const map = config?.avatarMap
    if (!map || !stage.current) return
    stage.current.setParts(partsFor(map, outfit, reading ? ['book'] : props.split(',')))
  }, [config, outfit, props, reading, notice])

  // 확정된 말과 흐르는 초안.
  useEffect(() => {
    const since = Date.now() - 2000
    const feeder = new SentenceFeeder()
    const speak = (turn: string, index: number, text: string, final: boolean) => {
      const key = `${turn}:${index}`
      // 소리가 없으면 확정된 말만 바로 보여 준다.
      if (!final && latest.current?.voice.phase !== 'ready') return
      for (const sentence of feeder.take(key, text, final)) speaker.current!.say(key, sentence)
    }
    const onEvents = (events: EngineEvent[]) => {
      for (const event of events) {
        if (Date.parse(event.at) < since || event.channel === 'call') continue
        if (event.type === 'turn.started') {
          flags.current.thinking = true
          setFailure(null)
        } else if (event.type === 'reply.completed' || event.type === 'proactive.sent') {
          flags.current.thinking = false
          if (event.redacted) continue
          if (event.type === 'proactive.sent') director.current?.react('wave')
          const turn = event.type === 'proactive.sent' ? `proactive-${event.seq}` : event.turn_id!
          const messages = event.messages?.map((message) => message.text) ?? [event.text ?? '']
          messages.forEach((text, index) => speak(turn, index, text, true))
          setFollowUp(false)
        } else if (event.type === 'turn.failed') {
          flags.current.thinking = false
          director.current?.emote('sorry', 6)
          setFailure({ turnId: event.turn_id!, attempt: event.attempt!,
            needsSettings: ['auth_failed', 'missing_api_key', 'model_not_found', 'quota_exceeded', 'daily_call_limit_reached']
              .includes(event.detail_code ?? '') })
        }
      }
    }
    const offEvents = window.companion.conv!.onEvents(onEvents)
    const offDelta = window.companion.conv!.onDelta((delta: EngineDelta) =>
      delta.channel !== 'call' && delta.messages.forEach((text, index) => speak(delta.turn_id, index, text, false)))
    return () => {
      offEvents()
      offDelta()
    }
  }, [])

  // 미루기와 말풍선 감추기.
  const suppressed = !!state?.overlay.suppressed
  // 통화 중에는 "통화 중" 자세로 있고, 말풍선과 목소리는 미룬다(engine-api L9).
  const inCall = state?.call.phase === 'active'
  useEffect(() => { speaker.current!.setHeld(open || suppressed || inCall) }, [open, suppressed, inCall])
  useEffect(() => { if (inCall) speaker.current!.hush() }, [inCall])
  useEffect(() => { speaker.current!.setBubbleHidden(!!state?.overlay.appWatching) }, [state?.overlay.appWatching])
  useEffect(() => { if (suppressed) speaker.current!.hush() }, [suppressed])
  const voicePhase = state?.voice.phase
  useEffect(() => { if (voicePhase !== 'ready') speaker.current!.hush() }, [voicePhase])

  // 처음 부를 때의 인사, 돌려보낼 때의 인사, 같이 하기의 끝.
  const greet = state?.overlay.greet ?? 0
  useEffect(() => {
    if (!greet) return
    speaker.current!.say('greet', '왔어.')
    speaker.current!.say('hint', HINT)
  }, [greet])
  const leaving = state?.overlay.leaving
  useEffect(() => {
    if (!leaving) return
    speaker.current!.close()
    speaker.current!.setHeld(false)
    director.current?.react('wave', 0.15)
    speaker.current!.say('bye', leaving === 'visit' ? '가게에 갔어.' : '갈게.')
  }, [leaving])
  const together = state?.overlay.activity
  const previous = useRef(together)
  useEffect(() => {
    if (previous.current === 'focus' && together === 'idle') {
      director.current?.react('stretch')
      speaker.current!.say(`done-${Date.now()}`, '다 했다. 수고했어.')
    }
    previous.current = together
  }, [together])

  // 입력칸: 단축키·메뉴·두 번 누르기.
  const request = state?.overlay.inputRequest ?? 0
  const handled = useRef<number | null>(null)
  useEffect(() => {
    if (!state) return
    // 창이 뜨기 전에 누른 단축키도 처리한다.
    if (handled.current === request) return
    const first = handled.current === null && request === 0
    handled.current = request
    if (!first) setOpen((value) => !value)
  }, [request, state])
  const focused = useRef(false)
  useEffect(() => {
    flags.current.typing = open
    // 열었던 적이 없으면 포커스를 건드리지 않는다.
    if (!open && !focused.current) return
    focused.current = open
    void window.companion.overlay!.input(open).then(() => { if (open) input.current?.focus() })
  }, [open])

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (speaker.current!.speaking) speaker.current!.hush()
      else {
        speaker.current!.close()
        setFailure(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const submit = async (spoken?: string) => {
    const text = (spoken ?? draft).trim()
    if (!text || !(state && primaryRoom(state).conversation.connected)) return
    const busy = flags.current.thinking || speaker.current!.speaking
    setDraft('')
    setOpen(false)
    setFollowUp(busy)
    flags.current.thinking = true
    director.current?.touch()
    const result = await window.companion.conv!.send(PRIMARY_ROOM, text, crypto.randomUUID(), 'overlay')
    if (!result.ok) {
      flags.current.thinking = false
      setDraft(text)
      setOpen(true)
      setNotice(result.error.userMessage)
    }
  }

  const onInputKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      setOpen(false)
    } else if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void submit()
    }
  }

  const onPointerDown = (event: PointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0 || !stage.current?.hitTest(event.clientX, event.clientY)) return
    event.currentTarget.setPointerCapture(event.pointerId)
    press.current = { x: event.screenX, y: event.screenY, dragging: false }
  }
  const onPointerMove = (event: PointerEvent<HTMLCanvasElement>) => {
    // 창 위의 커서는 메인이 알려 주는 것보다 빠르다. 같은 좌표계라 그대로 덮는다.
    cursor.current = { x: event.clientX, y: event.clientY, idleMs: 0, at: performance.now() }
    const held = press.current
    if (!held) return
    if (!held.dragging && Math.hypot(event.screenX - held.x, event.screenY - held.y) < DRAG_PX) return
    if (!held.dragging) {
      held.dragging = true
      void window.companion.overlay!.drag('start')
    }
    void window.companion.overlay!.drag('move')
  }
  const onPointerUp = (event: PointerEvent<HTMLCanvasElement>) => {
    const held = press.current
    press.current = null
    if (!held) return
    if (held.dragging) {
      void window.companion.overlay!.drag('end')
      return
    }
    // 누르기: 말하는 중이면 조용히, 아니면 부위 반응. 엔진에는 보내지 않는다.
    director.current?.touch()
    if (speaker.current!.speaking) return speaker.current!.hush()
    const part = stage.current?.hitTest(event.clientX, event.clientY)
    if (part && !stage.current?.playMotion(part)) director.current?.react(part)
  }

  const connected = !!(state && primaryRoom(state).conversation.connected)
  const warming = connected && state?.engine.phase === 'warming'
  // 듣기 모델이 올라온 때에만 보인다.
  const canTalk = connected && !inCall && !open && state.voice.phase === 'ready' && state.voice.tier === 'full'
    && !!state.voice.listen
  const status = !state ? '' : !connected ? '다시 연결하는 중이에요' : warming ? '첫 답이 조금 늦을 수 있어요' : ''

  return (
    <div className="stage" data-ready={ready || undefined} data-leaving={leaving || undefined} data-perch={perch} data-dock={dock || undefined}
      data-peek={peek || undefined}>
      <div className="shadow" ref={shadow} aria-hidden="true" />
      <Effects items={effects} layer={fxLayer} />
      <canvas ref={canvas} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
        onDoubleClick={(event) => stage.current?.hitTest(event.clientX, event.clientY) && setOpen(true)}
        onContextMenu={(event) => {
          event.preventDefault()
          void window.companion.overlay!.menu()
        }}
        onWheel={(event) => {
          if (event.ctrlKey && state) void window.companion.overlay!.setScale(state.overlay.scale + (event.deltaY < 0 ? 0.05 : -0.05))
        }} />
      <div className="top">
        {bubble && (
          <div className="bubble" ref={bubbleBox} data-hit data-pinned={bubble.pinned || undefined} role="status"
            onMouseEnter={() => speaker.current!.hover(true)} onMouseLeave={() => speaker.current!.hover(false)}>
            <p onClick={() => speaker.current!.togglePin()}><TypedText bubble={bubble} /></p>
            <button type="button" aria-label="말풍선 닫기" onClick={() => speaker.current!.close()}>×</button>
            {bubble.text.length > 90 && (
              <button type="button" className="link" onClick={() => void window.companion.overlay!.openApp()}>앱에서 보기</button>
            )}
          </div>
        )}
        {!bubble && state && primaryRoom(state).conversation.typing && !state.overlay.appWatching && (
          <div className="bubble thinking" ref={bubbleBox} aria-label="생각하는 중">···</div>
        )}
      </div>
      <div className="bottom">
        {failure && (
          <div className="band" data-hit>
            <span>답을 만들지 못했어요</span>
            <button type="button" onClick={() => {
              void window.companion.conv!.retry(PRIMARY_ROOM, failure.turnId, failure.attempt)
              setFailure(null)
            }}>다시 시도</button>
            {failure.needsSettings && <button type="button" onClick={() => void window.companion.overlay!.openApp()}>설정 열기</button>}
          </div>
        )}
        {(status || notice) && <div className="band" data-hit>{status || notice}</div>}
        {followUp && <div className="band">이어서 들을게</div>}
        {inCall && <div className="band" data-testid="overlay-in-call">📱 통화 중</div>}
        {canTalk && (
          <TalkButton show={talkShown} micId={state.call.prefs.micId} onStart={() => speaker.current!.hush()}
            onText={(text) => void submit(text)} onError={setNotice} />
        )}
        {open && (
          <div className="input" data-hit>
            <textarea ref={input} value={draft} rows={Math.min(4, draft.split('\n').length)} maxLength={4000}
              placeholder={`${state?.app.characterName ?? ''}에게 말하기`} aria-label={`${state?.app.characterName ?? ''}에게 말하기`}
              onChange={(event) => setDraft(event.target.value)} onKeyDown={onInputKey}
              onBlur={() => setOpen(false)} />
          </div>
        )}
      </div>
    </div>
  )
}
