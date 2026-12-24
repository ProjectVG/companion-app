import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { readCharacter } from '../../src/main/pack/character'
import { DEFAULT_LINES, EMPTY_LINES, readLines } from '../../src/shared/lines'

const ENGINE = resolve(__dirname, '../../../engine/src')
const dir = mkdtempSync(join(tmpdir(), 'companion-lines-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('캐릭터 파일의 고정 대사', () => {
  it('기본 캐릭터는 리리아이고 앱이 말하는 문장을 모두 갖고 있다', () => {
    const raw = JSON.parse(readFileSync(join(ENGINE, '../characters/liria.json'), 'utf8')) as { lines: Record<string, unknown> }
    for (const key of Object.keys(DEFAULT_LINES)) expect(raw.lines, key).toHaveProperty(key)
    const { name, lines } = readCharacter(ENGINE)
    expect(name).toBe('리리아')
    expect(lines.call_answer).toBe('네, 주인님. 말씀하세요.')
    expect(lines.suggestions).toHaveLength(3)
  })

  it('다른 캐릭터 파일을 고를 수 있고, 없는 문장은 기본값이다', () => {
    const file = join(dir, 'other.json')
    writeFileSync(file, JSON.stringify({ name: '지호', lines: { call_bye: '잘 자요.', call_nudge: 3, suggestions: [] } }))
    const { name, lines } = readCharacter(ENGINE, file)
    expect([name, lines.call_bye, lines.call_nudge]).toEqual(['지호', '잘 자요.', DEFAULT_LINES.call_nudge])
    expect(lines.suggestions).toEqual(EMPTY_LINES.suggestions)
  })

  it('파일이 없거나 깨져도 앱은 뜬다', () => {
    expect(readCharacter(ENGINE, join(dir, 'none.json'))).toEqual({ name: '', lines: EMPTY_LINES })
    expect(readLines('x')).toEqual(EMPTY_LINES)
  })
})
