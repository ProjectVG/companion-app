/** 팩의 사진 목록을 화면이 쓸 모양(id → 주소·설명)으로 읽는다. 팩은 읽기만 한다. */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fillName } from '../../shared/names'
import { packSchema, photosSchema } from '../../shared/pack-schema'
import type { PackPhoto } from '../../shared/ipc'
import { packUrl } from './path'

const read = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''))

/** 팩이 없거나 잘못됐으면 빈 목록. invalid는 기록용이다. */
export function loadPhotos(root: string | null, characterName?: string): { photos: Record<string, PackPhoto>; invalid: boolean } {
  if (!root) return { photos: {}, invalid: false }
  try {
    packSchema.parse(read(join(root, 'pack.json')))
    const list = join(root, 'photos', 'photos.json')
    if (!existsSync(list)) return { photos: {}, invalid: false }
    const photos = Object.fromEntries(photosSchema.parse(read(list))
      .map((item) => [item.id, { url: packUrl(`photos/${item.file}`), desc: characterName ? fillName(item.desc, characterName) : item.desc }]))
    return { photos, invalid: false }
  } catch {
    return { photos: {}, invalid: true }
  }
}
