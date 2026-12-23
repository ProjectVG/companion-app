/** 캐릭터의 프로필(design-system 6절 Avatar). 팩의 사진이 있으면 사진, 없을 때만 이름의 첫 글자. */
import { useNames } from '../names'

export function Avatar({ src, name, size = 40 }: { src?: string | null; name?: string; size?: number }) {
  const { character } = useNames()
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: Math.round(size * 0.4) }} aria-hidden="true">
      {src ? <img src={src} alt="" draggable={false} /> : name ?? Array.from(character)[0]}
    </span>
  )
}
