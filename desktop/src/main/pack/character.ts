/** 엔진의 페르소나 파일에서 기본 캐릭터 이름을 읽는다. 엔진이 뜨기 전, 사본이 없을 때만 쓴다. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export function defaultCharacterName(engineSource: string): string {
  try {
    const text = readFileSync(join(engineSource, '..', 'characters', 'seoha.json'), 'utf8').replace(/^\uFEFF/, '')
    const { name } = JSON.parse(text) as { name?: unknown }
    return typeof name === 'string' ? name : ''
  } catch {
    return ''
  }
}
