/**
 * 기능 플래그(docs/desktop/design/features.md). 지금은 대화(메시지와 음성 통화)에 집중하고 나머지는 감춘다.
 * 다시 열 때는 여기 기본값을 바꾼다. 개발·시험은 COMPANION_FEATURES로 켠다("all" 또는 "feed,visit").
 */
export const FEATURE_NAMES = ['feed', 'visit', 'together', 'video'] as const
export type Feature = (typeof FEATURE_NAMES)[number]
export type Features = Readonly<Record<Feature, boolean>>

export const DEFAULT_FEATURES: Features = {
  /** 피드(SNS). 끄면 엔진도 글을 만들지 않는다. */
  feed: false,
  /** 놀러 가기. */
  visit: false,
  /** 같이 있기(오버레이). */
  together: false,
  /** 영상 통화. 끄면 음성으로만 걸고 받는다. */
  video: false,
}

export function readFeatures(value: string | undefined): Features {
  const names = (value ?? '').split(',').map((name) => name.trim()).filter(Boolean)
  if (!names.length) return DEFAULT_FEATURES
  return Object.fromEntries(FEATURE_NAMES.map((name) =>
    [name, names.includes('all') || names.includes(name)])) as Record<Feature, boolean>
}
