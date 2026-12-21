/** 장면의 움직임. 움직임 줄이기(운영체제 설정)면 시차와 입자를 멈춘다. */
import { useEffect, useRef, useState, type RefObject } from 'react'

/** 가장 앞층이 움직이는 최대 거리(px). quality-bar V3. */
export const PARALLAX_MAX = 12

export function usePrefersReducedMotion(): boolean {
  const query = '(prefers-reduced-motion: reduce)'
  const [reduced, setReduced] = useState(() => typeof matchMedia === 'function' && matchMedia(query).matches)
  useEffect(() => {
    if (typeof matchMedia !== 'function') return
    const media = matchMedia(query)
    const on = () => setReduced(media.matches)
    media.addEventListener('change', on)
    return () => media.removeEventListener('change', on)
  }, [])
  return reduced
}

/**
 * 마우스 위치(-1..1)를 부드럽게 따라가 요소의 CSS 변수 --px, --py로 둔다.
 * 층은 이 값에 자기 배율을 곱해 움직인다(앞층 PARALLAX_MAX px). 꺼져 있으면 0으로 돌아가 멈춘다.
 */
export function useParallax(target: RefObject<HTMLElement | null>, enabled: boolean): void {
  const goal = useRef({ x: 0, y: 0 })
  useEffect(() => {
    const element = target.current
    if (!element) return
    if (!enabled) {
      element.style.setProperty('--px', '0')
      element.style.setProperty('--py', '0')
      return
    }
    const now = { x: 0, y: 0 }
    let frame = 0
    const move = (event: PointerEvent) => {
      goal.current = { x: (event.clientX / window.innerWidth) * 2 - 1, y: (event.clientY / window.innerHeight) * 2 - 1 }
    }
    const tick = () => {
      now.x += (goal.current.x - now.x) * 0.06
      now.y += (goal.current.y - now.y) * 0.06
      element.style.setProperty('--px', now.x.toFixed(4))
      element.style.setProperty('--py', now.y.toFixed(4))
      frame = requestAnimationFrame(tick)
    }
    window.addEventListener('pointermove', move)
    frame = requestAnimationFrame(tick)
    return () => {
      window.removeEventListener('pointermove', move)
      cancelAnimationFrame(frame)
    }
  }, [target, enabled])
}
