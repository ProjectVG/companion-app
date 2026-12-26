// node --test .github/scripts/select-tests.test.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { E2E, outputs, select } from './select-tests.mjs'

const root = fileURLToPath(new URL('../..', import.meta.url))
const ALL_E2E = Object.keys(E2E)
const ALL = { engine: true, desktop: true, e2e: ALL_E2E }
const NONE = { engine: false, desktop: false, e2e: [] }
const only = (...e2e) => ({ engine: false, desktop: true, e2e })
const expect = (file, want) => assert.deepEqual(select([file]), want, file)

test('문서만 바꾸면 아무것도 돌지 않는다', () => {
  assert.deepEqual(select(['docs/desktop/design/build-and-test.md', 'docs/desktop/design/mockup/a.png', 'README.md',
    'CLAUDE.md', 'desktop/README.md', 'assets-src/scenes/LICENSES.md']), NONE)
})

test('코드가 담는 md는 문서가 아니다', () => {
  expect('engine/vendor/memlab/PATCHES.md', ALL)
  expect('engine/README.md', ALL)
  expect('desktop/licenses/note.md', only(...ALL_E2E))
  expect('.github/release-notes.md', ALL)
})

test('엔진은 엔진·데스크톱(계약 시험)·화면 시험 전부', () => {
  expect('engine/src/companion_engine/character.py', ALL)
})

test('이미지 모듈', () => {
  expect('desktop/src/main/images/library.ts', only('messenger-chat', 'portraits', 'photos'))
})

test('놀러 가기 전용', () => {
  expect('desktop/src/main/visit/visit.ts', only('visit'))
  expect('desktop/src/renderer/app/visit/SceneView.tsx', only('visit'))
  // 전역으로 불리는 CSS와 다른 화면이 쓰는 파일은 넓게
  expect('desktop/src/renderer/app/visit/visit.css', only(...ALL_E2E))
  expect('desktop/src/shared/visit.ts', only(...ALL_E2E))
  expect('desktop/src/main/pack/scenes.ts', only(...ALL_E2E))
})

test('화면 위 캐릭터 전용', () => {
  expect('desktop/src/main/overlay/controller.ts', only('overlay'))
  expect('desktop/src/renderer/overlay/Overlay.tsx', only('overlay'))
  expect('desktop/src/renderer/overlay/overlay.css', only('overlay'))
  for (const shared of ['core.ts', 'stage.ts', 'sentences.ts']) expect(`desktop/src/renderer/overlay/${shared}`, only(...ALL_E2E))
  // 새 파일은 어디서 쓸지 모르므로 넓게
  expect('desktop/src/renderer/overlay/new.ts', only(...ALL_E2E))
})

test('시험 장면 팩은 놀러 가기·화면 위 캐릭터와 엔진', () => {
  expect('desktop/tests/fixtures/scene-pack/pack.json', { engine: true, desktop: true, e2e: ['overlay', 'visit'] })
})

test('엔진이 읽는 desktop 폴더를 바꾸면 엔진 시험도 돈다', () => {
  const engine = join(root, 'engine')
  const read = ['src', 'tests'].flatMap((dir) => readdirSync(join(engine, dir), { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.py'))
    .flatMap((name) => [...readFileSync(join(engine, dir, name), 'utf8').matchAll(/"desktop"((?:\s*\/\s*"[^"]+")+)/g)])
    .map(([, rest]) => ['desktop', ...[...rest.matchAll(/"([^"]+)"/g)].map((m) => m[1])].join('/')))
  assert.ok(read.length, '읽는 곳을 하나도 찾지 못했다')
  for (const folder of read) assert.equal(select([`${folder}/x`]).engine, true, folder)
})

test('E2E 파일 하나만 바꾸면 그것만', () => {
  expect('desktop/e2e/messenger.e2e.mjs', only('messenger-chat', 'messenger-settings', 'messenger-layout'))
  for (const name of ['portraits', 'photos', 'overlay', 'visit']) expect(`desktop/e2e/${name}.e2e.mjs`, only(name))
  expect('desktop/e2e/helpers.mjs', only(...ALL_E2E))
  expect('desktop/e2e/new.e2e.mjs', only(...ALL_E2E))
})

test('그 밖의 desktop은 엔진을 빼고 전부', () => {
  for (const file of ['desktop/src/shared/ipc.ts', 'desktop/src/preload/bridge.ts', 'desktop/src/renderer/app/App.tsx',
    'desktop/package.json', 'desktop/package-lock.json', 'desktop/electron.vite.config.ts', 'desktop/scripts/overlay-q/harness.mjs']) {
    expect(file, only(...ALL_E2E))
  }
})

test('표에 없는 파일은 전부', () => {
  for (const file of ['.github/workflows/ci.yml', '.gitignore', 'voice/src/companion_voice/server.py', 'assets-src/icon/a.svg', 'new-folder/a.txt']) {
    expect(file, ALL)
  }
})

test('여러 파일은 합집합', () => {
  assert.deepEqual(select(['docs/a.md', 'desktop/src/main/visit/visit.ts', 'desktop/src/main/overlay/menu.ts']), only('overlay', 'visit'))
  assert.deepEqual(select(['desktop/src/main/visit/visit.ts', 'engine/src/x.py']), ALL)
})

test('바뀐 파일을 모르면 전부', () => {
  assert.deepEqual(select([]), ALL)
})

test('E2E 목록이 저장소의 시험 파일과 맞는다', () => {
  const scripts = readdirSync(join(root, 'desktop', 'e2e')).filter((name) => name.endsWith('.e2e.mjs'))
  const used = new Set(Object.values(E2E).map((args) => args.split(' ')[0].replace('e2e/', '')))
  assert.deepEqual([...used].sort(), scripts.sort())
})

test('규칙에 적은 전용 파일이 실제로 있다', () => {
  for (const file of ['main/images', 'main/visit', 'main/overlay', 'renderer/app/visit', 'renderer/overlay/Effects.tsx',
    'renderer/overlay/Overlay.tsx', 'renderer/overlay/TalkButton.tsx', 'renderer/overlay/bubble-layout.ts',
    'renderer/overlay/speaker.ts', 'renderer/overlay/main.tsx', 'renderer/overlay/index.html', 'renderer/overlay/overlay.css']) {
    assert.ok(existsSync(join(root, 'desktop', 'src', file)), file)
  }
})

test('matrix 출력', () => {
  assert.deepEqual(outputs(NONE), ['engine=false', 'desktop=false', 'e2e=[]'])
  assert.deepEqual(JSON.parse(outputs(only('photos'))[2].slice('e2e='.length)), [{ name: 'photos', args: E2E.photos }])
})

test('명령으로 돌리면 GITHUB_OUTPUT에 쓰고, 목록이 없으면 전부', () => {
  const dir = mkdtempSync(join(tmpdir(), 'select-'))
  try {
    const run = (...args) => {
      const out = join(dir, `out-${args.length}`)
      const done = spawnSync(process.execPath, [fileURLToPath(new URL('./select-tests.mjs', import.meta.url)), ...args],
        { env: { ...process.env, GITHUB_OUTPUT: out }, encoding: 'utf8' })
      assert.equal(done.status, 0, done.stderr)
      return readFileSync(out, 'utf8').trim().split('\n')
    }
    assert.deepEqual(run(), outputs(ALL))
    writeFileSync(join(dir, 'changed.txt'), 'docs/a.md\n')
    assert.deepEqual(run(join(dir, 'changed.txt')), outputs(NONE))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
