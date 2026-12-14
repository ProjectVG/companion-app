/** 먼지. 자기·꼬리·고개 들기를 같은 간격으로 되풀이하지 않는다. 팩에 그림이 있으면 그것을 쓴다. */
import { useEffect, useState } from 'react'

type Pose = 'sleep' | 'tail' | 'look'

export function Cat({ image, petted }: { image: string | null; petted: number }) {
  const [pose, setPose] = useState<Pose>('sleep')
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const next = () => {
      setPose((current) => {
        const others = (['sleep', 'tail', 'look'] as const).filter((other) => other !== current)
        return others[Math.floor(Math.random() * others.length)]!
      })
      timer = setTimeout(next, 4000 + Math.random() * 9000)
    }
    timer = setTimeout(next, 3000 + Math.random() * 5000)
    return () => clearTimeout(timer)
  }, [])
  useEffect(() => {
    if (petted) setPose('tail')
  }, [petted])
  return (
    <span className="cat" data-pose={pose} key={petted} aria-hidden="true">
      {image ? <img src={image} alt="" /> : (
        <svg viewBox="0 0 100 70">
          <path className="tail" d="M74 52 q22 0 18 -22" />
          <ellipse cx="52" cy="50" rx="30" ry="17" />
          <g className="face">
            <circle cx="28" cy="34" r="15" />
            <path d="M16 26 l2 -15 l11 9 z M30 20 l11 -8 l1 15 z" />
          </g>
        </svg>
      )}
    </span>
  )
}
