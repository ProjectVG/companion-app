/**
 * 앱에 담긴 그림(desktop/art, docs/desktop/design/images.md 14절).
 *
 *   style.jpg              화풍의 기준 그림. 모든 그림을 만들 때 넣는다
 *   characters/<이름>.jpg   준비된 캐릭터의 기준 얼굴
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export interface Art {
  style(): Buffer | null
  character(name: string): Buffer | null
}

export function bundledArt(folder: string): Art {
  const read = (...path: string[]) => {
    try {
      return readFileSync(join(folder, ...path))
    } catch {
      return null
    }
  }
  return {
    style: () => read('style.jpg'),
    // 이름은 캐릭터 파일에서 온다. 폴더 밖을 읽지 않게 검사한다.
    character: (name) => (/^[a-z0-9-]{1,40}$/.test(name) ? read('characters', `${name}.jpg`) : null),
  }
}
