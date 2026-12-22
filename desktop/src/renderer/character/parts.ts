/** 팩의 아바타를 움직이는 값 만들기: 옷·소품과 표정. */
import type { AvatarMap } from '../../shared/pack-schema'

export function partsFor(map: AvatarMap, outfit: string | null | undefined, holding: string[]): Record<string, number> {
  const parts: Record<string, number> = { ...(outfit ? map.outfits[outfit]?.parts : {}) }
  for (const [name, prop] of Object.entries(map.props)) {
    for (const [id, value] of Object.entries(prop.parts)) parts[id] = holding.includes(name) ? value : 0
  }
  return parts
}

/** 가장 센 감정. 오버레이와 같은 기준이다. */
export function moodKey(mood: Record<string, number> | undefined): string {
  const [top] = Object.entries(mood ?? {}).sort((a, b) => b[1] - a[1])
  return top && top[1] >= 0.15 ? top[0] : 'neutral'
}
