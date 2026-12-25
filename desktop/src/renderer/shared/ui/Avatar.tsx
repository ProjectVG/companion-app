/** 캐릭터의 프로필(design-system 6절 Avatar). 팩의 사진이 있으면 사진, 없을 때만 이름의 첫 글자. */
import { useNames } from '../names'

export function Avatar({ src, name, tone, size = 40 }: {
  src?: string | null; name?: string; tone?: number; size?: number
}) {
  const names = useNames()
  return (
    <span className="avatar" data-tone={tone ?? names.tone ?? 0} style={{ width: size, height: size, fontSize: Math.round(size * 0.4) }} aria-hidden="true">
      {src ? <img src={src} alt="" draggable={false} /> : Array.from(name ?? names.character)[0]}
    </span>
  )
}
