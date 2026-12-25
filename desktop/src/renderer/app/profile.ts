/** 지금 상태 문구(quality-bar M2). */
import type { Presence } from '../../shared/engine-types'

export { profilePhoto } from '../../shared/portrait'

/** 지금 하는 일. 문구는 캐릭터 파일의 활동 라벨이다. */
export function statusText(presence: Presence | null | undefined): string {
  return presence?.label ?? ''
}

const SKIES: Record<string, string> = { clear: '맑음', cloudy: '흐림', rain: '비', snow: '눈' }

/** 머리글의 "서고 정리 중 · 비". */
export function presenceText(presence: Presence | null | undefined): string {
  const status = statusText(presence)
  const sky = presence?.weather ? SKIES[presence.weather.sky] : undefined
  return sky ? `${status} · ${sky}` : status
}
