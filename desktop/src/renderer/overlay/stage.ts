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

export interface EmbeddedStage extends AvatarRenderer {
  /** 담는 상자가 바뀌면 크기를 다시 맞춘다. */
  refit(): void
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
    resolution: window.devicePixelRatio || 1,
  })

  const model = await Live2DModel.from(modelUrl, { ticker: Ticker.shared, autoHitTest: false, autoFocus: false })
  const internal = model.internalModel as unknown as Internal
  // 오버레이는 위쪽을 말풍선 자리로 조금 비운다.
  const headroom = box ? 1 : 0.82
  const fit = () => {
    const { width, height } = size()
    model.scale.set(1)
    model.scale.set(Math.min(width / model.width, (height * headroom) / model.height))
    model.anchor.set(0.5, 1)
    model.position.set(width / 2, height)
    if (box) {
      // 모델의 기준점이 그려지는 상자와 어긋나 발치가 잘린다. 상자의 아래 가운데를 맞춘다.
      const drawn = model.getBounds()
      model.position.set(width - (drawn.x + drawn.width / 2), 2 * height - (drawn.y + drawn.height))
    }
  }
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
