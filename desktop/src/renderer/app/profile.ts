/** 서하의 프로필 사진 고르기와 지금 상태 문구(quality-bar M2). */
import type { Presence } from '../../shared/engine-types'

/** 팩의 faces({옷: 주소})에서 지금 옷의 얼굴, 없으면 집·첫 번째. 사진이 없으면 null. */
export function profilePhoto(faces: Record<string, string> | undefined, outfit: string | null | undefined): string | null {
  if (!faces) return null
  return (outfit && faces[outfit]) || faces.home || Object.values(faces)[0] || null
}

/** 엔진의 활동 이름 → 사람 말. 모르는 활동은 엔진이 준 라벨을 쓴다. */
const STATUS: Record<string, string> = {
  morning: '집에서 아침 준비하는 중',
  open_shop: '가게 문 여는 중',
  lunch: '점심 먹는 중',
  shop: '가게에서 일하는 중',
  closing: '가게 마감하는 중',
  evening: '퇴근해서 집에 있어요',
  sleep: '자는 중',
  sleep_in: '늦잠 자는 중',
  day_off: '쉬는 날, 밖에 나와 있어요',
}

export function statusText(presence: Presence | null | undefined): string {
  if (!presence) return ''
  return STATUS[presence.activity] ?? presence.label
}

const SKIES: Record<string, string> = { clear: '맑음', cloudy: '흐림', rain: '비', snow: '눈' }

/** 머리글의 "가게에서 일하는 중 · 비". */
export function presenceText(presence: Presence | null | undefined): string {
  const status = statusText(presence)
  const sky = presence?.weather ? SKIES[presence.weather.sky] : undefined
  return sky ? `${status} · ${sky}` : status
}
