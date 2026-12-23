import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { syncShortcuts, type ShortcutDeps } from '../../src/main/system/shortcuts'
import { APP_ID, INSTALL_GUID } from '../../src/shared/install'
import { DEFAULT_APP_NAME } from '../../src/shared/names'

const EXE = 'C:\\Programs\\Companion\\Companion.exe'

describe('바로가기 이름 맞추기', () => {
  let root: string
  let menu: string
  let desktop: string
  let stored: string | null
  let deps: ShortcutDeps
  /** 시험의 바로가기 파일은 내용이 가리키는 대상이다. */
  const put = (folder: string, name: string, target = EXE) => writeFileSync(join(folder, `${name}.lnk`), target)
  const has = (folder: string, name: string) => existsSync(join(folder, `${name}.lnk`))

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'shortcuts-'))
    menu = join(root, 'menu')
    desktop = join(root, 'desktop')
    mkdirSync(menu)
    mkdirSync(desktop)
    stored = '서하'
    deps = { folders: [menu, desktop], exe: EXE, read: () => stored, write: (name) => { stored = name; return true },
      target: (path) => readFileSync(path, 'utf8') }
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('두 곳의 이름과 ShortcutName을 함께 바꾼다', () => {
    put(menu, '서하')
    put(desktop, '서하')
    expect(syncShortcuts('우리 집', deps)).toBe('renamed')
    expect([has(menu, '우리 집'), has(desktop, '우리 집'), has(menu, '서하'), stored]).toEqual([true, true, false, '우리 집'])
  })

  it('같은 이름이거나 설치본이 아니면 아무것도 하지 않는다', () => {
    put(menu, '서하')
    expect(syncShortcuts('서하', deps)).toBe('unchanged')
    stored = null
    expect(syncShortcuts('우리 집', deps)).toBe('unchanged')
    expect(has(menu, '서하')).toBe(true)
  })

  it('지운 바로가기는 만들지 않고, 남의 바로가기는 건드리지 않는다', () => {
    put(desktop, '서하', 'C:\\other.exe')
    expect(syncShortcuts('우리 집', deps)).toBe('renamed')
    expect([has(menu, '우리 집'), has(desktop, '우리 집'), has(desktop, '서하')]).toEqual([false, false, true])
  })

  it('새 이름의 파일이 이미 있으면 하나도 바꾸지 않는다', () => {
    put(menu, '서하')
    put(desktop, '서하')
    put(desktop, '우리 집', 'C:\\other.exe')
    expect(syncShortcuts('우리 집', deps)).toBe('conflict')
    expect([has(menu, '서하'), has(desktop, '서하'), stored]).toEqual([true, true, '서하'])
  })

  it('ShortcutName을 쓰지 못하면 파일 이름을 되돌린다', () => {
    put(menu, '서하')
    expect(syncShortcuts('우리 집', { ...deps, write: () => false })).toBe('failed')
    expect([has(menu, '서하'), has(menu, '우리 집')]).toEqual([true, false])
  })
})

describe('설치 이름', () => {
  const yml = readFileSync(resolve(__dirname, '../../electron-builder.yml'), 'utf8')
  const value = (key: string) => new RegExp(`^\\s*${key}: (\\S+)`, 'm').exec(yml)?.[1]

  it('electron-builder.yml과 앱이 같은 값을 쓴다', () => {
    expect([value('appId'), value('guid'), value('shortcutName')]).toEqual([APP_ID, INSTALL_GUID, DEFAULT_APP_NAME])
  })
})
