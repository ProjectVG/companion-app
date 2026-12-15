/** 시간 기반 난수의 분포. 시험에서는 난수를 주입한다. */
export type Rng = () => number

export const between = (rng: Rng, low: number, high: number) => low + (high - low) * rng()

/** 평균 mean인 감마 분포(모양 4): 지수 분포 네 개의 합. 0에 몰리지 않고 가끔 길어진다. */
export function gamma4(rng: Rng, mean: number): number {
  let sum = 0
  for (let i = 0; i < 4; i += 1) sum -= Math.log(1 - rng() * 0.999999)
  return (sum / 4) * mean
}

/** 직전에 고른 것을 빼고 고른다(같은 반응이 이어지지 않게). */
export function pickOther<T>(rng: Rng, options: readonly T[], last: T | undefined): T {
  const pool = options.length > 1 ? options.filter((option) => option !== last) : options
  return pool[Math.floor(rng() * pool.length) % pool.length]!
}
