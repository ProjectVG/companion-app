/**
 * PixiJS 8 + untitled-pixi-live2d-engine 무대.
 * 설계의 첫 선택인 easy-live2d 1.2는 Cubism Core R5가 필요해 R3 Core로는 뜨지 않았다(r0-findings.md).
 * - 클릭 통과: 창은 기본으로 마우스를 흘려보내고(forward로 이동만 받는다), 커서 아래 픽셀의
 *   alpha가 있을 때만 받는다. 렌더 직후(UTILITY 순서)에 읽어 preserveDrawingBuffer 없이 된다.
 * - 입 모양: beforeModelUpdate(물리 뒤, 모델 갱신 앞)에서 매 프레임 써야 모션에 덮이지 않는다.
 */
import 'pixi.js/unsafe-eval' // CSP script-src 'self'에서 eval 없이 돌린다.
import { Application, extensions, loadTextures, Ticker, UPDATE_PRIORITY, WebGLRenderer } from 'pixi.js'
import { Live2DModel, Live2DPlugin } from 'untitled-pixi-live2d-engine/cubism'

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

export async function startStage(canvas: HTMLCanvasElement, modelUrl: string): Promise<() => void> {
  const started = performance.now()
  // Pixi의 텍스처 작업자는 blob: 주소라 CSP(script-src 'self')에 막히고 로드가 끝나지 않는다.
  loadTextures.config!.preferWorkers = false
  extensions.add(Live2DPlugin)
  const app = new Application()
  await app.init({
    canvas,
    preference: 'webgl',
    backgroundAlpha: 0,
    resizeTo: window,
    autoDensity: true,
    resolution: window.devicePixelRatio || 1,
  })

  const model = await Live2DModel.from(modelUrl, { ticker: Ticker.shared, autoHitTest: false, autoFocus: false })
  const internal = model.internalModel as unknown as Internal
  const fit = () => {
    model.scale.set(1)
    model.scale.set(Math.min(window.innerWidth / model.width, window.innerHeight / model.height))
    model.anchor.set(0.5, 1)
    model.position.set(window.innerWidth / 2, window.innerHeight)
  }
  fit()
  window.addEventListener('resize', fit)
  app.stage.addChild(model)

  let mouth: number | null = null
  let applied: number | null = null
  const mouthId = internal.getIdSafe('ParamMouthOpenY')
  const mouthIndex = internal.coreModel.getParameterIndex(mouthId)
  model.internalModel.on('beforeModelUpdate', () => {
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
    const next = !(cursor && readAlpha(cursor.x, cursor.y) >= OPAQUE_ALPHA)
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

  return () => {
    window.removeEventListener('mousemove', onMove)
    window.removeEventListener('resize', fit)
    document.documentElement.removeEventListener('mouseleave', onLeave)
    delete window.__companionStage
    app.destroy({ removeView: false }, { children: true })
  }
}
