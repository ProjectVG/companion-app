/**
 * 장면 위의 빛 층(quality-bar V4): 천천히 옮겨 가는 햇빛 띠, 떠다니는 먼지 입자, 커피 김, 창의 빗줄기.
 * 입자와 빗줄기는 캔버스 하나에 그린다. 움직임 줄이기면 한 장면만 그리고 멈춘다.
 */
import { useEffect, useRef } from 'react'
import type { Light, Scene } from '../../../shared/visit'

type Rect = [number, number, number, number]

const BEAM: Record<Light, number> = { day: 0.3, late: 0.42, evening: 0.28, night: 0 }
const MOTES: Record<Light, number> = { day: 34, late: 42, evening: 22, night: 8 }

export function LightLayers({ scene, light, raining, reduced }: {
  scene: Scene
  light: Light
  raining: boolean
  reduced: boolean
}) {
  const window_ = scene.window
  const kettle = scene.objects.find((object) => object.id === 'counter_kettle')
  return (
    <>
      {BEAM[light] > 0 && window_ && (
        <div className="beams" data-testid="beams" aria-hidden="true" data-light={light}
          style={{ left: `${window_[0] * 100}%`, top: `${window_[1] * 100}%`, width: `${window_[2] * 100}%`,
            height: `${(1 - window_[1]) * 100}%`, ['--beam' as string]: BEAM[light] }}>
          <i /><i /><i />
        </div>
      )}
      <LightCanvas window_={window_} light={light} raining={raining} reduced={reduced} />
      {kettle && (
        <div className="steam" data-testid="steam" aria-hidden="true"
          style={{ left: `${(kettle.rect[0] + kettle.rect[2] * 0.5) * 100}%`, top: `${kettle.rect[1] * 100}%` }}>
          <i /><i /><i />
        </div>
      )}
    </>
  )
}

interface Mote { x: number; y: number; r: number; vx: number; vy: number; phase: number }

function LightCanvas({ window_, light, raining, reduced }: {
  window_: Rect | null
  light: Light
  raining: boolean
  reduced: boolean
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const element = canvas.current
    const context = element?.getContext('2d')
    if (!element || !context) return
    const box = element.getBoundingClientRect()
    const scale = Math.min(window.devicePixelRatio || 1, 2)
    element.width = Math.max(1, Math.round(box.width * scale))
    element.height = Math.max(1, Math.round(box.height * scale))
    const W = element.width
    const H = element.height
    const random = Math.random
    // 먼지는 햇빛이 드는 창 아래쪽 넓은 부채꼴에 뜬다. 창이 없으면 화면 왼쪽 위 절반.
    const [wx, wy, ww] = window_ ?? [0.1, 0.2, 0.3, 0.3]
    const motes: Mote[] = Array.from({ length: MOTES[light] }, () => ({
      x: (wx + random() * (ww + 0.3)) * W, y: (wy + random() * 0.65) * H, r: (0.8 + random() * 1.6) * scale,
      vx: (random() - 0.4) * 0.12 * scale, vy: (random() - 0.55) * 0.1 * scale, phase: random() * 6.28,
    }))
    const drops = raining && window_ ? Array.from({ length: 46 }, () => ({
      x: random(), y: random(), len: 0.05 + random() * 0.09, speed: 0.35 + random() * 0.55,
    })) : []
    const tone = light === 'evening' ? '255, 205, 150' : light === 'night' ? '255, 224, 170' : '255, 244, 220'
    let frame = 0
    let last = performance.now()
    const draw = (time: number, dt: number) => {
      context.clearRect(0, 0, W, H)
      for (const mote of motes) {
        mote.x += mote.vx * dt * 0.06
        mote.y += mote.vy * dt * 0.06
        if (mote.x < 0) mote.x = W
        if (mote.x > W) mote.x = 0
        if (mote.y < 0) mote.y = H * 0.85
        if (mote.y > H) mote.y = H * 0.2
        const glow = 0.25 + 0.35 * (0.5 + 0.5 * Math.sin(time / 1400 + mote.phase))
        context.fillStyle = `rgba(${tone}, ${glow})`
        context.beginPath()
        context.arc(mote.x, mote.y, mote.r, 0, Math.PI * 2)
        context.fill()
      }
      if (drops.length && window_) {
        const [x0, y0, w0, h0] = window_
        context.save()
        context.beginPath()
        context.rect(x0 * W, y0 * H, w0 * W, h0 * H)
        context.clip()
        context.strokeStyle = 'rgba(225, 238, 248, 0.55)'
        context.lineWidth = 1.2 * scale
        context.lineCap = 'round'
        for (const drop of drops) {
          drop.y += (drop.speed * dt) / 1000
          if (drop.y > 1.1) { drop.y = -0.1; drop.x = random() }
          const px = (x0 + drop.x * w0) * W
          const py = (y0 + (drop.y - drop.len) * h0) * H
          context.beginPath()
          context.moveTo(px, py)
          context.lineTo(px - 0.012 * W, py + drop.len * h0 * H)
          context.stroke()
        }
        context.restore()
      }
    }
    if (reduced) {
      draw(0, 0)
      return
    }
    const tick = (time: number) => {
      draw(time, Math.min(64, time - last))
      last = time
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [window_, light, raining, reduced])
  return <canvas ref={canvas} className="light-canvas" data-testid="light-canvas" data-rain={raining} aria-hidden="true" />
}
