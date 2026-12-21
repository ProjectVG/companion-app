/**
 * PixiJS 8 + untitled-pixi-live2d-engine 무대.
 * 설계의 첫 선택인 easy-live2d 1.2는 Cubism Core R5가 필요해 R3 Core로는 뜨지 않았다(r0-findings.md).
 * - 클릭 통과: 창은 기본으로 마우스를 흘려보내고(forward로 이동만 받는다), 커서 아래 픽셀의
 *   alpha가 있을 때만 받는다. 렌더 직후(UTILITY 순서)에 읽어 preserveDrawingBuffer 없이 된다.
 * - 입 모양: beforeModelUpdate(물리 뒤, 모델 갱신 앞)에서 매 프레임 써야 모션에 덮이지 않는다.
 * - overlay는 창 전체 크기와 클릭 통과를 쓴다. embedded(아바타 문서)는 담는 상자를 따르고 클릭 통과가 없다.
 */
import 'pixi.js/unsafe-eval' // CSP script-src 'self'에서 eval 없이 돌린다.
import { Application, extensions, loadTextures, Ticker, UPDATE_PRIORITY, WebGLRenderer } from 'pixi.js'
import { Live2DModel, Live2DPlugin } from 'untitled-pixi-live2d-engine/cubism'
import { DEFAULT_PARAMS, type AvatarMap } from '../../shared/pack-schema'
import type { AvatarRenderer, Params } from '../character/contract'

const OPAQUE_ALPHA = 16
/** 창 높이에서 발 아래 여백의 비율. 그림자가 잘리지 않게 한다. */
const FOOT_PAD = 0.03
/** 그려진 범위 아래 끝과 발끝 사이(px). 실측: 640px 창에서 발끝이 1~2px 위에 떠 있었다. */
const FOOT_TRIM = 1

export interface StageProbe {
  app: Application
  setMouth(value: number | null): void
  alphaAt(x: number, y: number): number
  ignoring(): boolean
  fps(): number
  info(): { canvas: [number, number]; mouthRange: [number, number] | null; mouth: number | null }
  loadMs: number
}

/** 라이브러리 타입이 숨긴 것 중 쓰는 것만. */
interface Internal {
  getIdSafe(id: string): unknown
  originalWidth: number
  originalHeight: number
  coreModel: {
    setPartOpacityById(id: unknown, value: number): void
    getParameterIndex(id: unknown): number
    getParameterCount(): number
    getParameterMinimumValue(index: number): number
    getParameterMaximumValue(index: number): number
    getParameterValueByIndex(index: number): number
    setParameterValueById(id: unknown, value: number): void
  }
}

declare global {
  interface Window {
    /** 실측·시험용. 권한이 있는 기능은 담지 않는다. */
    __companionStage?: StageProbe
    /** 연출 확인용: 입력을 덮고(표정·시각·앉은 자리) 반응을 일으킨다. */
    __overlayProbe?: {
      override(value: Partial<import('../character/director').DirectorInput>): void
      react(kind: string): string | null
      expression(): { name: string; sleepiness: number }
      params(): Record<string, number>
      /** 말풍선에 문장을 띄운다(시험용). */
      say(text: string): void
      layout(): { feet: { x: number; y: number }; head: { x: number; y: number }; width: number } | null
    }
  }
}

interface CommonOptions {
  map: AvatarMap | null
  /** 프레임마다 값을 만든다. dt는 초. */
  frame(dt: number): Params
}

export interface OverlayStageOptions extends CommonOptions {
  mode: 'overlay'
  /** 말풍선·입력칸처럼 캔버스 밖 요소 위인가. 그 위에서는 클릭을 받는다. */
  domHit(x: number, y: number): boolean
  /** 누르거나 끄는 중에는 클릭 통과를 바꾸지 않는다. */
  pressed(): boolean
}

export interface EmbeddedStageOptions extends CommonOptions {
  mode: 'embedded'
}

export type StageOptions = OverlayStageOptions | EmbeddedStageOptions

/** 그려진 캐릭터의 자리(창 좌표, CSS px). 그림자·말풍선 꼬리가 이걸 따른다. */
export interface StageLayout {
  /** 발치 가운데 */
  feet: { x: number; y: number }
  /** 머리 가운데 */
  head: { x: number; y: number }
  /** 몸이 차지하는 너비 */
  width: number
}

export interface EmbeddedStage extends AvatarRenderer {
  /** 담는 상자가 바뀌면 크기를 다시 맞춘다. */
  refit(): void
  /** 그리는 최대 프레임 수. 움직이지 않을 때 낮춘다(O9). */
  setFps(fps: number): void
  layout(): StageLayout
}

/**
 * 렌더 해상도: 화면 배율의 정수 배(최소 2배)로 그려 가장자리가 선명하다.
 * 배율 125·150%처럼 정수가 아니면 배율 그대로는 반 픽셀에 걸려 흐려진다(O6). 한 번 더 큰 정수 배로 그리고
 * 브라우저가 줄여 보여 준다.
 */
export function renderResolution(dpr: number): number {
  return Math.max(2, Math.ceil(dpr - 1e-6))
}

export async function startStage(canvas: HTMLCanvasElement, modelUrl: string, options: StageOptions): Promise<EmbeddedStage> {
  const box = options.mode === 'embedded' ? canvas.parentElement! : null
  const size = () => box
    ? { width: box.clientWidth, height: box.clientHeight }
    : { width: window.innerWidth, height: window.innerHeight }
  const started = performance.now()
  // Pixi의 텍스처 작업자는 blob: 주소라 CSP(script-src 'self')에 막히고 로드가 끝나지 않는다.
  loadTextures.config!.preferWorkers = false
  extensions.add(Live2DPlugin)
  const app = new Application()
  await app.init({
    canvas,
    preference: 'webgl',
    backgroundAlpha: 0,
    resizeTo: box ?? window,
    autoDensity: true,
    resolution: renderResolution(window.devicePixelRatio || 1),
    antialias: true,
  })
  // 움직이는 동안 60, 가만히 있으면 30. 모니터가 빨라도 그 이상은 그리지 않는다.
  app.ticker.maxFPS = 60

  const model = await Live2DModel.from(modelUrl, { ticker: Ticker.shared, autoHitTest: false, autoFocus: false,
    // 오버레이는 눈에 보이는 그림의 아래(발)를 기준으로 선다. 캔버스 아래는 발과 다르다.
    anchorMode: box ? 'canvas' : 'drawable' })
  const internal = model.internalModel as unknown as Internal
  // 오버레이는 위쪽을 말풍선 자리로 조금 비운다.
  const headroom = box ? 1 : 0.82
  const fit = () => {
    const { width, height } = size()
    // 오버레이는 발 아래에 그림자 자리를 비워 둔다(main/overlay/geometry.ts의 footPad와 같은 비율).
    const pad = box ? 0 : Math.round(height * FOOT_PAD)
    // 그려진 범위의 아래 끝은 발끝보다 조금 아래(투명 가장자리)라, 발끝이 창 윗변에 정확히 닿도록 그만큼 내린다.
    const trim = box ? 0 : FOOT_TRIM
    model.scale.set(1)
    model.anchor.set(0.5, 1)
    model.position.set(0, 0)
    const natural = model.getBounds()
    const base = box ? { w: model.width, h: model.height } : { w: natural.width, h: natural.height }
    model.scale.set(Math.min(width / base.w, (height * headroom - pad) / base.h))
    model.position.set(width / 2, height - pad + trim)
    if (box) {
      // 모델의 기준점이 그려지는 상자와 어긋나 발치가 잘린다. 상자의 아래 가운데를 맞춘다.
      const drawn = model.getBounds()
      model.position.set(width - (drawn.x + drawn.width / 2), 2 * height - (drawn.y + drawn.height))
    }
    const drawn = model.getBounds()
    place = { feet: { x: drawn.x + drawn.width / 2, y: drawn.y + drawn.height - trim },
      head: { x: drawn.x + drawn.width / 2, y: drawn.y + drawn.height * 0.14 }, width: drawn.width }
  }
  let place: StageLayout = { feet: { x: 0, y: 0 }, head: { x: 0, y: 0 }, width: 0 }
  fit()
  window.addEventListener('resize', fit)
  app.stage.addChild(model)

  let mouth: number | null = null
  let applied: number | null = null
  const names = { ...DEFAULT_PARAMS, ...options.map?.params }
  const mouthId = internal.getIdSafe(names.mouth_open!)
  const mouthIndex = internal.coreModel.getParameterIndex(mouthId)
  // 표준 이름 → 모델에 있는 파라미터. 없는 것은 조용히 건너뛴다.
  const known = new Map(Object.entries(names).map(([name, id]) => [name, internal.getIdSafe(id)] as const)
    .filter(([, id]) => internal.coreModel.getParameterIndex(id) < internal.coreModel.getParameterCount()))
  let frame: Params = {}
  let parts: [unknown, number][] = []
  const write = () => {
    for (const [name, value] of Object.entries(frame)) {
      const id = known.get(name)
      if (id !== undefined) internal.coreModel.setParameterValueById(id, value)
    }
  }
  // 모션 뒤(물리 앞)에 한 번 써서 머리카락이 따라오게 하고, 갱신 직전에 다시 써서 덮이지 않게 한다.
  model.internalModel.on('afterMotionUpdate', write)
  model.internalModel.on('beforeModelUpdate', () => {
    write()
    for (const [id, opacity] of parts) internal.coreModel.setPartOpacityById(id, opacity)
    if (mouth !== null) internal.coreModel.setParameterValueById(mouthId, mouth)
    applied = mouthIndex < internal.coreModel.getParameterCount()
      ? internal.coreModel.getParameterValueByIndex(mouthIndex)
      : null
  })

  const renderer = app.renderer as WebGLRenderer
  const gl = renderer.gl
  const pixel = new Uint8Array(4)
  /** 창 좌표(CSS px)의 alpha. 렌더 직후에만 유효하다. */
  const readAlpha = (x: number, y: number) => {
    const px = Math.floor(x * renderer.resolution)
    const py = gl.drawingBufferHeight - 1 - Math.floor(y * renderer.resolution)
    if (px < 0 || py < 0 || px >= gl.drawingBufferWidth || py >= gl.drawingBufferHeight) return 0
    const bound = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.readPixels(px, py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
    gl.bindFramebuffer(gl.FRAMEBUFFER, bound)
    return pixel[3]!
  }

  // 값은 모델 갱신(NORMAL) 앞에서 만든다.
  app.ticker.add((ticker) => { frame = options.frame(Math.min(0.1, ticker.deltaMS / 1000)) }, undefined, UPDATE_PRIORITY.HIGH)

  let release = () => {}
  if (options.mode === 'overlay') {
    const overlay = options
    let ignoring = true
    void window.companion.overlay!.setIgnoreMouse(true)
    let cursor: { x: number; y: number } | null = null
    const probes: { x: number; y: number; done: (alpha: number) => void }[] = []
    const onMove = (event: MouseEvent) => { cursor = { x: event.clientX, y: event.clientY } }
    const onLeave = () => { cursor = null }
    window.addEventListener('mousemove', onMove)
    document.documentElement.addEventListener('mouseleave', onLeave)

    app.ticker.add(() => {
      for (const probe of probes.splice(0)) probe.done(readAlpha(probe.x, probe.y))
      const next = !(overlay.pressed()
        || (cursor && (overlay.domHit(cursor.x, cursor.y) || readAlpha(cursor.x, cursor.y) >= OPAQUE_ALPHA)))
      if (next !== ignoring) {
        ignoring = next
        void window.companion.overlay!.setIgnoreMouse(next)
      }
    }, undefined, UPDATE_PRIORITY.UTILITY)

    let lastProbe = 0
    window.__companionStage = {
      app,
      setMouth: (value) => { mouth = value },
      alphaAt: (x, y) => {
        // 다음 렌더 뒤에 읽어 두고, 직전 값을 돌려준다(두 번 부르면 최신 값).
        probes.push({ x, y, done: (alpha) => { lastProbe = alpha } })
        return lastProbe
      },
      ignoring: () => ignoring,
      fps: () => app.ticker.FPS,
      info: () => ({
        canvas: [internal.originalWidth, internal.originalHeight],
        mouthRange: mouthIndex < internal.coreModel.getParameterCount()
          ? [internal.coreModel.getParameterMinimumValue(mouthIndex), internal.coreModel.getParameterMaximumValue(mouthIndex)]
          : null,
        mouth: applied,
      }),
      loadMs: performance.now() - started,
    }
    release = () => {
      window.removeEventListener('mousemove', onMove)
      document.documentElement.removeEventListener('mouseleave', onLeave)
      delete window.__companionStage
    }
  }

  return {
    refit: () => {
      app.resize()
      fit()
    },
    setFps: (fps) => { app.ticker.maxFPS = fps },
    layout: () => place,
    setParams: (next) => { frame = next },
    setParts: (next) => { parts = Object.entries(next).map(([id, opacity]) => [internal.getIdSafe(id), opacity]) },
    playMotion: (name) => {
      const groups = options.map?.motions[name]
      const group = Array.isArray(groups) ? groups[Math.floor(Math.random() * groups.length)] : groups
      if (!group) return false
      void model.motion(group)
      return true
    },
    hitTest: (x, y) => {
      const bounds = model.getBounds()
      if (x < bounds.x || x > bounds.x + bounds.width || y < bounds.y || y > bounds.y + bounds.height) return null
      const ratio = (y - bounds.y) / bounds.height
      const areas = Object.entries(options.map?.hit_areas ?? {})
      const found = areas.find(([, area]) => ratio >= area.y[0] && ratio < area.y[1])
      return found?.[0] ?? (ratio < 0.25 ? 'head' : 'body')
    },
    dispose: () => {
      release()
      window.removeEventListener('resize', fit)
      app.destroy({ removeView: false }, { children: true })
    },
  }
}
