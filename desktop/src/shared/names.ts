/**
 * 앱 이름과 캐릭터 이름(docs/desktop/design/names.md). 이름 규칙과 조사는 엔진(character.py)과 같고 같은 예제 표로 시험한다.
 */

/** 기본 앱 이름. 바꾸면 electron-builder.yml의 nsis.shortcutName도 같이 바꾼다(단위 시험이 확인한다). */
export const DEFAULT_APP_NAME = 'MIYOU'
export const CHARACTER_NAME_MAX = 12
export const APP_NAME_MAX = 20

const NAME = /^[가-힣A-Za-z0-9]+(?: [가-힣A-Za-z0-9]+)*$/
/** Windows가 파일 이름으로 쓰지 못하는 말. 앱 이름은 바로가기 파일 이름이 된다. */
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i

export type Josa = '은/는' | '이/가' | '을/를' | '과/와' | '이라고/라고' | '이라는/라는' | '이다/다' | '으로/로' | '으로서/로서'

/** 정리한 이름. 규칙에 어긋나면 null. */
export function validName(value: string, max = CHARACTER_NAME_MAX): string | null {
  const name = value.trim().normalize('NFC')
  return name.length <= max && NAME.test(name) ? name : null
}

export function validAppName(value: string): string | null {
  const name = validName(value, APP_NAME_MAX)
  return name && !RESERVED.test(name) ? name : null
}

const DIGIT_JONG: Record<string, number> = { 0: 21, 1: 8, 3: 16, 6: 1, 7: 8, 8: 8 }
const RIEUL = 8

/** 이름에 조사를 붙인다. 짝의 앞이 받침 있을 때다. 영문은 받침이 없다고 본다. */
export function josa(name: string, pair: Josa): string {
  const last = name.slice(-1)
  const jong = last >= '가' && last <= '힣' ? (last.charCodeAt(0) - 0xac00) % 28 : DIGIT_JONG[last] ?? 0
  const [withBatchim, without] = pair.split('/') as [string, string]
  const plain = !jong || (jong === RIEUL && pair.startsWith('으로'))
  return name + (plain ? without : withBatchim)
}

const PAIRS: readonly string[] = ['은/는', '이/가', '을/를', '과/와', '이라고/라고', '이라는/라는', '이다/다', '으로/로', '으로서/로서']

/** 팩 문구의 {name}·{name:은/는} 표식을 채운다. 팩은 밖에서 온 글이라 모르는 표식은 그대로 둔다. */
export function fillName(text: string, name: string): string {
  return text.replace(/\{name(?::([^{}]*))?\}/g, (marker, pair?: string) => {
    if (pair === undefined) return name
    return PAIRS.includes(pair) ? josa(name, pair as Josa) : marker
  })
}
