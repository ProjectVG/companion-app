import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { studyRequest } from '../../src/main/ipc/contract'
import { loadScenes } from '../../src/main/pack/scenes'
import { withoutPrivate } from '../../src/main/study/diagnostics'
import { SettingsStore } from '../../src/main/settings/app-settings'
import { APP_NAME_MAX, DEFAULT_APP_NAME, fillName, josa, validAppName, validName, type Josa } from '../../src/shared/names'

// engine/tests/test_names.py와 같은 예제다.
const JOSA: [string, Josa, string][] = [
  ['서하', '은/는', '서하는'], ['지훈', '은/는', '지훈은'],
  ['서하', '이/가', '서하가'], ['지훈', '이/가', '지훈이'],
  ['서하', '을/를', '서하를'], ['지훈', '을/를', '지훈을'],
  ['서하', '과/와', '서하와'], ['지훈', '과/와', '지훈과'],
  ['서하', '이라고/라고', '서하라고'], ['지훈', '이라고/라고', '지훈이라고'],
  ['서하', '이라는/라는', '서하라는'], ['지훈', '이라는/라는', '지훈이라는'],
  ['서하', '이다/다', '서하다'], ['지훈', '이다/다', '지훈이다'],
  ['서하', '으로/로', '서하로'], ['지훈', '으로/로', '지훈으로'], ['하늘', '으로/로', '하늘로'],
  ['지훈', '으로서/로서', '지훈으로서'], ['하늘', '으로서/로서', '하늘로서'], ['하늘', '은/는', '하늘은'],
  ['Mina', '은/는', 'Mina는'], ['Paul', '으로/로', 'Paul로'],
  ['미나2', '은/는', '미나2는'], ['미나3', '은/는', '미나3은'], ['미나1', '으로/로', '미나1로'],
  ['미나0', '으로/로', '미나0으로'], ['미나7', '이/가', '미나7이'], ['미나9', '이/가', '미나9가'],
]
const NAMES: [string, string | null][] = [
  ['지호', '지호'], ['  지호  ', '지호'], ['Min Ji', 'Min Ji'], ['가'.repeat(12), '가'.repeat(12)],
  ['\u1100\u1161', '가'], ['R2', 'R2'],
  ['', null], ['   ', null], ['가'.repeat(13), null], ['지  호', null], ['지\n호', null],
  ['지호(가명)', null], ['지호!', null], ['[지호]', null], ['ㅋㅋ', null], ['지호\u200b', null],
]

describe('이름 규칙', () => {
  it('조사 표', () => {
    for (const [name, pair, expected] of JOSA) expect(josa(name, pair)).toBe(expected)
  })

  it('이름 규칙', () => {
    for (const [value, expected] of NAMES) expect(validName(value), value).toBe(expected)
  })

  it('앱 이름은 20자까지이고 Windows 예약 이름은 안 된다', () => {
    expect(validAppName('가'.repeat(APP_NAME_MAX))).not.toBeNull()
    expect(validAppName('가'.repeat(APP_NAME_MAX + 1))).toBeNull()
    for (const name of ['CON', 'nul', 'Com1', 'lpt9']) expect(validAppName(name), name).toBeNull()
    expect(validAppName('Concert')).toBe('Concert')
  })

  it('요청 계약은 정리한 이름만 받는다', () => {
    const update = (op: 'engine.update' | 'app.update', changes: object) => studyRequest.safeParse({ op, changes, ...(op === 'engine.update' ? { roomId: 'c:liria' } : {}) }).success
    expect(update('engine.update', { character: { name: '지호' } })).toBe(true)
    expect(update('engine.update', { character: { name: null } })).toBe(true)
    expect(update('engine.update', { character: { name: '지호!' } })).toBe(false)
    expect(update('engine.update', { character: { former: [] } })).toBe(false)
    expect(update('app.update', { appName: '우리 집' })).toBe(true)
    expect(update('app.update', { appName: null })).toBe(true)
    expect(update('app.update', { appName: 'CON' })).toBe(false)
  })

  it('진단 파일의 앱 설정에는 이름이 없다', () => {
    const settings = new SettingsStore(join(__dirname, 'no-such-file.json')).current
    const clean = withoutPrivate({ ...settings, appName: '우리 집', characterName: '지호' })
    expect(JSON.stringify(clean)).not.toMatch(/우리 집|지호/)
  })
})

/** 화면에 나올 수 있는 글자(문자열·템플릿·JSX 글, HTML·CSS)만 본다. 주석은 보지 않는다. */
function shownText(file: string): string[] {
  const source = readFileSync(file, 'utf8')
  if (/\.(html|css)$/.test(file)) return [source.replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\//g, '')]
  const found: string[] = []
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const walk = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isJsxText(node) || ts.isTemplateHead(node)
        || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) found.push(node.text)
    ts.forEachChild(node, walk)
  }
  walk(tree)
  return found
}

describe('팩 문구', () => {
  const PACK = resolve(__dirname, '../fixtures/scene-pack')

  it('표식을 이름과 조사로 채우고 모르는 표식은 둔다', () => {
    expect(fillName('{name}네, {name:이/가} {name:은/는} {name:뭐}', '지훈')).toBe('지훈네, 지훈이 지훈은 {name:뭐}')
  })

  it('장면의 이름과 설명을 지금 이름으로 읽는다', () => {
    const { scenes } = loadScenes(PACK, 'default', () => {}, '지호')
    const home = scenes.find((scene) => scene.place === 'home')!
    expect(home.name).toBe('지호네')
    expect(JSON.stringify(scenes)).toContain('지호가 좋아하는 시인')
    expect(JSON.stringify(scenes)).not.toContain('{name')
  })
})

describe('화면 문구', () => {
  it('src의 문자열과 HTML에 기본 이름을 직접 쓰지 않는다', () => {
    const root = resolve(__dirname, '../../src')
    const hits = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((name) => /\.(tsx?|html|css|js)$/.test(name))
      .flatMap((name) => shownText(join(root, name)).filter((text) => /서하|리리아|MIYOU/.test(text))
        .map((text) => `${relative(root, join(root, name)).replaceAll('\\', '/')}: ${text.trim()}`))
    // 허용하는 곳은 기본 앱 이름 하나다. 캐릭터 이름과 대사는 캐릭터 파일에만 있다.
    expect(hits).toEqual([`shared/names.ts: ${DEFAULT_APP_NAME}`])
  })
})
