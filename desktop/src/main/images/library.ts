/**
 * 캐릭터 폴더의 그림과 정보(docs/desktop/design/images.md 7절). 데이터 폴더에 두어
 * 친구 삭제와 모든 데이터 삭제 때 엔진이 함께 지우고, 대화 초기화는 건드리지 않는다.
 *
 *   characters/<id>/photo.jpg, photo.json    화면의 프로필과 그 정보
 *   characters/<id>/images/face.jpg          기준 얼굴(AI가 만든 것만)
 *   characters/<id>/images/looks.json        외모가 비어 있는 캐릭터에게 한 번 정한 외모
 *   characters/<id>/images/chat/<사진>.jpg    채팅으로 보낸 사진. 지우는 것은 엔진이 한다
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { PHOTO_ID } from '../../shared/photo'
import type { PortraitSource } from '../../shared/portrait'
import type { Variation } from './recipe'

export const PHOTO_FILE = 'photo.jpg'
const META_FILE = 'photo.json'
const IMAGES = 'images'
const FACE_FILE = join(IMAGES, 'face.jpg')
const LOOKS_FILE = join(IMAGES, 'looks.json')
export const FACE_HOST = 'face'
const CHAT = join(IMAGES, 'chat')
const CHARACTER_ID = /^[a-z0-9-]{1,40}$/

export interface PhotoMeta {
  source?: PortraitSource
  /** 그림이 어디서 왔는가. 옛 기록에는 없고, 그때의 source 'user'는 어느 쪽인지 알 수 없다. */
  made?: 'ai' | 'file'
  /** 자동 생성을 시도한 적이 있다. 성공이든 실패든 다시 하지 않는다. */
  tried?: boolean
  /** 마지막으로 만든 AI 그림의 조합. */
  variation?: Variation
}

/** 지금 photo.jpg가 AI가 만든 것이 확실한가. */
const drawn = (meta: PhotoMeta) => meta.made === 'ai' || (meta.made === undefined && meta.source === 'ai')

export class ImageLibrary {
  constructor(private readonly home: () => string) {}

  /** 주소의 id는 검사하고 쓴다. */
  folder(characterId: string): string | null {
    return CHARACTER_ID.test(characterId) ? join(this.home(), characterId) : null
  }

  stored(characterId: string): { source: PortraitSource; url: string } | null {
    const folder = this.folder(characterId)
    if (!folder) return null
    try {
      const version = Math.round(statSync(join(folder, PHOTO_FILE)).mtimeMs)
      return { source: this.meta(characterId).source ?? 'ai', url: `pack://${FACE_HOST}/${characterId}?v=${version}` }
    } catch {
      return null
    }
  }

  photo(characterId: string): Buffer | null {
    return this.read(characterId, PHOTO_FILE)
  }

  /** 사진을 만들 때 쓰는 기준 얼굴. 사용자가 고른 파일과 팩의 얼굴은 되지 않는다. */
  face(characterId: string): Buffer | null {
    return this.read(characterId, FACE_FILE) ?? (drawn(this.meta(characterId)) ? this.photo(characterId) : null)
  }

  meta(characterId: string): PhotoMeta {
    try {
      return JSON.parse(this.read(characterId, META_FILE)!.toString('utf8')) as PhotoMeta
    } catch {
      return {}
    }
  }

  markTried(characterId: string): boolean {
    return this.write(characterId, META_FILE, JSON.stringify({ ...this.meta(characterId), tried: true }))
  }

  /** AI가 만든 그림. 기준 얼굴은 처음 것을 지킨다. 새 그림으로 바꾸면 만들 때마다 조금씩 다른 사람이 된다. */
  saveDrawn(characterId: string, image: Buffer, source: PortraitSource, variation: Variation): boolean {
    const base = this.face(characterId)
    if (!this.read(characterId, FACE_FILE) && !this.write(characterId, FACE_FILE, base ?? image)) return false
    if (!this.write(characterId, PHOTO_FILE, image)) return false
    return this.write(characterId, META_FILE, JSON.stringify({ ...this.meta(characterId), source, made: 'ai', variation }))
  }

  /** 사용자가 고른 파일. 기준 얼굴은 건드리지 않는다. */
  savePicked(characterId: string, image: Buffer): boolean {
    const meta = this.meta(characterId)
    // 옛 AI 그림을 덮기 전에 기준 얼굴로 남긴다.
    const old = drawn(meta) && !this.read(characterId, FACE_FILE) ? this.photo(characterId) : null
    if (old && !this.write(characterId, FACE_FILE, old)) return false
    // 정보를 먼저 바꾼다. 중간에 꺼져도 사용자의 파일이 AI 그림으로 읽히지 않는다.
    return this.write(characterId, META_FILE, JSON.stringify({ ...meta, source: 'user', made: 'file' }))
      && this.write(characterId, PHOTO_FILE, image)
  }

  /** 프로필에서 제거. 보이던 것이 AI 그림이면 기준 얼굴도 지우고, 고른 파일이면 그 밑의 기준 얼굴은 남긴다. */
  remove(characterId: string): void {
    const folder = this.folder(characterId)
    if (!folder || !existsSync(folder)) return
    const { tried, variation, ...meta } = this.meta(characterId)
    if (drawn(meta)) rmSync(join(folder, FACE_FILE), { force: true })
    rmSync(join(folder, PHOTO_FILE), { force: true })
    this.write(characterId, META_FILE, JSON.stringify({ tried, variation }))
  }

  looks(characterId: string): string | null {
    try {
      const { looks } = JSON.parse(this.read(characterId, LOOKS_FILE)!.toString('utf8')) as { looks?: unknown }
      return typeof looks === 'string' && looks ? looks : null
    } catch {
      return null
    }
  }

  saveLooks(characterId: string, looks: string): boolean {
    return this.write(characterId, LOOKS_FILE, JSON.stringify({ looks }))
  }

  saveChatPhoto(characterId: string, photoId: string, image: Buffer): boolean {
    return PHOTO_ID.test(photoId) && this.write(characterId, join(CHAT, `${photoId}.jpg`), image)
  }

  chatPhoto(characterId: string, photoId: string): Buffer | null {
    return PHOTO_ID.test(photoId) ? this.read(characterId, join(CHAT, `${photoId}.jpg`)) : null
  }

  private read(characterId: string, name: string): Buffer | null {
    const folder = this.folder(characterId)
    if (!folder) return null
    try {
      return readFileSync(join(folder, name))
    } catch {
      return null
    }
  }

  /** 캐릭터 폴더가 없으면(지운 친구) 만들지 않는다. */
  private write(characterId: string, name: string, data: string | Buffer): boolean {
    const folder = this.folder(characterId)
    if (!folder || !existsSync(folder)) return false
    const path = join(folder, name)
    try {
      // 캐릭터 폴더 아래의 images(와 chat)만 만든다.
      if (name.startsWith(IMAGES)) mkdirSync(dirname(path), { recursive: true })
      writeFileSync(`${path}.tmp`, data)
      renameSync(`${path}.tmp`, path)
      return true
    } catch {
      return false
    }
  }
}
