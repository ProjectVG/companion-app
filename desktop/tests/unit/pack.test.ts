/** 엔진 시험과 같은 예제 팩을 넣는다(character-pack.md 1절). */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { loadPhotos } from '../../src/main/pack/photos'
import { resolvePackFile } from '../../src/main/pack/path'
import { presenceLine } from '../../src/shared/engine-types'

const PACK = join(__dirname, '..', '..', '..', 'engine', 'tests', 'fixtures', 'pack')
const temp = mkdtempSync(join(tmpdir(), 'pack-'))
afterAll(() => rmSync(temp, { recursive: true, force: true }))

describe('팩 사진', () => {
  it('예제 팩의 사진은 pack:// 주소가 팩 안의 파일을 가리킨다', () => {
    const { photos, invalid } = loadPhotos(PACK)
    expect(invalid).toBe(false)
    expect(Object.keys(photos)).toHaveLength(7)
    for (const photo of Object.values(photos)) {
      expect(readFileSync(resolvePackFile(PACK, photo.url)!).subarray(1, 4).toString()).toBe('PNG')
    }
  })

  it('팩이 없으면 비어 있고, 팩 밖을 가리키면 통째로 거부한다', () => {
    expect(loadPhotos(null)).toEqual({ photos: {}, invalid: false })
    cpSync(PACK, temp, { recursive: true })
    const file = join(temp, 'photos', 'photos.json')
    const items = JSON.parse(readFileSync(file, 'utf8'))
    items[0].file = '../pack.json'
    writeFileSync(file, JSON.stringify(items))
    expect(loadPhotos(temp)).toEqual({ photos: {}, invalid: true })
  })
})

describe('지금 하는 일', () => {
  it('날씨 한 단어를 붙인다', () => {
    const base = { activity: 'shop', label: '가게 보는 중', place: 'shop', outfit: 'shop', busy: 1, awake: true,
      props: [], pose: null, weather: null }
    expect(presenceLine(base)).toBe('가게 보는 중')
    expect(presenceLine({ ...base, weather: { sky: 'rain', temp_c: 4 } })).toBe('가게 보는 중 · 비')
    expect(presenceLine(null)).toBe('')
  })
})
