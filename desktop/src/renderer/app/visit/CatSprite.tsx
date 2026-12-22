/**
 * 먼지(고양이) 스프라이트. 자고, 꼬리를 흔들고, 앉아 있다가 가끔 다른 자리로 걸어간다(quality-bar V8).
 * 같은 간격으로 되풀이하지 않도록 동작과 시간을 무작위로 고른다. 왼쪽으로 걸을 때는 그림을 뒤집는다.
 */
import { useEffect, useRef, useState } from 'react'
import type { CatSprite as Sprite, SceneObject } from '../../../shared/visit'
import { usePrefersReducedMotion } from './motion'

type Pose = 'sleep' | 'tail' | 'sit' | 'walk'
/** 걷는 속도: 화면 폭 대비 초당 비율. */
const SPEED = 0.028

export function CatSprite({ object, sprite, petted, reduced, onPress }: {
  object: SceneObject
  sprite: Sprite
  petted: number
  reduced?: boolean
  onPress: () => void
}) {
  const prefersReduced = usePrefersReducedMotion()
  const still = reduced ?? prefersReduced
  const [pose, setPose] = useState<Pose>('sleep')
  const [spot, setSpot] = useState(0)
  const [facing, setFacing] = useState<1 | -1>(1)
  const [travel, setTravel] = useState(0)
  const [frame, setFrame] = useState(0)
  const here = useRef(0)
  const busy = useRef(false)

  // 동작을 이어 간다.
  useEffect(() => {
    if (still) return
    let timer: ReturnType<typeof setTimeout>
    const later = (ms: number, next: () => void) => { timer = setTimeout(next, ms) }
    const rest = () => {
      busy.current = false
      setPose('sleep')
      later(7000 + Math.random() * 13000, wake)
    }
    const wake = () => {
      const pick = Math.random()
      if (pick < 0.5) {
        setPose('tail')
        later(3500 + Math.random() * 3500, rest)
      } else if (pick < 0.8 || sprite.spots.length < 2) {
        setPose('sit')
        later(4500 + Math.random() * 5500, rest)
      } else {
        const to = (here.current + 1) % sprite.spots.length
        const from = sprite.spots[here.current]!
        const goal = sprite.spots[to]!
        const distance = Math.hypot(goal[0] - from[0], (goal[1] - from[1]) * 0.5)
        const seconds = Math.max(1.2, distance / SPEED)
        busy.current = true
        setFacing(goal[0] >= from[0] ? 1 : -1)
        setPose('sit')
        later(900, () => {
          setPose('walk')
          setTravel(seconds)
          setSpot(to)
          here.current = to
          later(seconds * 1000, () => {
            setTravel(0)
            setPose('sit')
            later(1800 + Math.random() * 2000, rest)
          })
        })
      }
    }
    later(3000 + Math.random() * 6000, wake)
    return () => clearTimeout(timer)
  }, [sprite.spots, still])

  // 쓰다듬으면 꼬리를 흔든다(걷는 중이면 그대로 간다).
  useEffect(() => {
    if (!petted || busy.current) return
    setPose('tail')
    const timer = setTimeout(() => setPose((current) => (current === 'tail' ? 'sleep' : current)), 4200)
    return () => clearTimeout(timer)
  }, [petted])

  const row = sprite.rows[pose]!
  useEffect(() => {
    setFrame(0)
    if (still || row.frames < 2) return
    const timer = setInterval(() => setFrame((current) => (current + 1) % row.frames), 1000 / row.fps)
    return () => clearInterval(timer)
  }, [pose, row.frames, row.fps, still])

  const [x, y, w, h] = sprite.spots[spot] ?? object.rect
  const columns = Math.max(...Object.values(sprite.rows).map((entry) => entry.frames))
  const rows = Object.keys(sprite.rows).length
  const at = (index: number, count: number) => (count > 1 ? (index / (count - 1)) * 100 : 0)
  return (
    <button type="button" className="hotspot cat-spot" data-object={object.id} data-actor="cat" data-pose={pose} data-spot={spot}
      aria-label={object.name} onClick={onPress}
      style={{ left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%`,
        transition: travel ? `left ${travel}s linear, top ${travel}s linear` : 'none' }}>
      <span className="cat-sprite" aria-hidden="true"
        style={{ backgroundImage: `url(${sprite.image})`, backgroundSize: `${columns * 100}% ${rows * 100}%`,
          backgroundPosition: `${at(frame, columns)}% ${at(row.row, rows)}%`, transform: `scaleX(${facing})` }} />
      <span className="tag" aria-hidden="true">{object.name}</span>
    </button>
  )
}
