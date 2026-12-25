/** 엔진의 캐릭터 파일에서 앱이 쓰는 것(기본 이름, 고정 대사)을 읽는다. 엔진과 같은 파일을 고른다(character.py). */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readLines, type CharacterLines } from '../../shared/lines'

/** file은 다른 캐릭터 파일의 경로(COMPANION_CHARACTER, 개발·시험용). id는 설치본의 준비된 캐릭터. */
export function readCharacter(engineSource: string, file?: string, id = 'liria'): { name: string; lines: CharacterLines } {
  try {
    const path = file || join(engineSource, '..', 'characters', `${id}.json`)
    const raw = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')) as { name?: unknown; lines?: unknown }
    return { name: typeof raw.name === 'string' ? raw.name : '', lines: readLines(raw.lines) }
  } catch {
    return { name: '', lines: readLines(null) }
  }
}
