/** 서하의 프로필(design-system 6절 Avatar). 팩의 사진이 있으면 사진, 없을 때만 글자. */
export function Avatar({ src, name = '서하', size = 40 }: { src?: string | null; name?: string; size?: number }) {
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: Math.round(size * 0.4) }} aria-hidden="true">
      {src ? <img src={src} alt="" draggable={false} /> : name.slice(0, 1)}
    </span>
  )
}
