/**
 * 시작 메뉴와 바탕화면의 바로가기 이름을 앱 이름에 맞춘다(docs/desktop/design/names.md 5절).
 * 삭제 프로그램은 ShortcutName의 이름으로 바로가기를 지우고, 업데이트는 고정 이름으로 되돌린다.
 * 그래서 파일 이름과 ShortcutName을 함께 바꾸고, 하나라도 못 바꾸면 둘 다 그대로 둔다.
 */
import { existsSync, renameSync } from 'node:fs'
import { join } from 'node:path'

export interface ShortcutDeps {
  folders: string[]
  /** 이 앱의 실행 파일. 이것을 가리키는 바로가기만 바꾼다. */
  exe: string
  /** ShortcutName. 설치하지 않았으면 null. */
  read(): string | null
  write(name: string): boolean
  /** 바로가기가 가리키는 대상. 읽지 못하면 예외. */
  target(path: string): string
}

export type ShortcutResult = 'unchanged' | 'renamed' | 'conflict' | 'failed'

export function syncShortcuts(wanted: string, deps: ShortcutDeps): ShortcutResult {
  const current = deps.read()
  if (current === null || current === wanted) return 'unchanged'
  const ours = (path: string): boolean => {
    try {
      return deps.target(path).toLowerCase() === deps.exe.toLowerCase()
    } catch {
      return false
    }
  }
  const moves: [string, string][] = []
  for (const folder of deps.folders) {
    const from = join(folder, `${current}.lnk`)
    const to = join(folder, `${wanted}.lnk`)
    // 사용자가 지운 바로가기는 다시 만들지 않는다.
    const move = existsSync(from) && ours(from)
    // 새 이름의 파일이 이미 있으면 덮지 않는다. 남의 것이면 ShortcutName이 가리켜서도 안 된다(삭제 때 지워진다).
    // Windows는 대소문자만 다른 이름을 같은 파일로 본다.
    if (existsSync(to) && from.toLowerCase() !== to.toLowerCase() && (move || !ours(to))) return 'conflict'
    if (move) moves.push([from, to])
  }
  const done: [string, string][] = []
  try {
    for (const [from, to] of moves) {
      renameSync(from, to)
      done.push([from, to])
    }
    if (!deps.write(wanted)) throw new Error('registry')
    return 'renamed'
  } catch {
    for (const [from, to] of done.reverse()) {
      try {
        renameSync(to, from)
      } catch { /* 되돌리지 못해도 앱은 계속 돈다. */ }
    }
    return 'failed'
  }
}
