/**
 * 캐릭터 프로필 이미지(docs/desktop/design/portraits.md). 이미지는 캐릭터의 데이터 폴더에 두어
 * 친구 삭제와 모든 데이터 삭제 때 엔진이 함께 지운다. 대화 초기화는 건드리지 않는다.
 *
 * 요금: 자동 생성은 친구를 추가했을 때만 시작하고, 부르기 전에 표시를 남겨 캐릭터마다 한 번만 시도한다.
 * electron에 기대지 않아 시험에서 그대로 쓴다.
 */
import { existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { NO_PORTRAIT, type Portrait, type PortraitError, type PortraitSource } from '../../shared/portrait'
import { PortraitFailure, portraitPrompt, requestPortrait, type ImageRequest, type Subject, type Usage } from './openai'

export const PHOTO_FILE = 'photo.jpg'
const META_FILE = 'photo.json'
export const FACE_HOST = 'face'
const CHARACTER_ID = /^[a-z0-9-]{1,40}$/

interface Meta {
  source?: PortraitSource
  /** 자동 생성을 시도한 적이 있다. 성공이든 실패든 다시 하지 않는다. */
  tried?: boolean
}

export interface PortraitDeps {
  /** characters/ 폴더. */
  home(): string
  hasKey(): boolean
  loadKey(): Promise<string | null>
  /** 자동 생성이 켜져 있는가. */
  auto(): boolean
  /** 자동 생성을 기다리는 캐릭터. 다시 켜도 남게 앱 설정에 둔다. */
  pending(): string[]
  setPending(ids: string[]): void
  /** 그림에 쓸 캐릭터 설정. 아직 읽을 수 없으면 null, 없는 캐릭터면 'gone'. */
  describe(characterId: string): Promise<Subject | 'gone' | null>
  /** 받은 이미지를 저장 크기의 JPEG로 다시 만든다(메타데이터가 지워진다). 이미지가 아니면 null. */
  normalize(bytes: Buffer): Buffer | null
  /** 팩의 얼굴. 직접 정한 이미지 다음, 자동으로 만든 것보다 먼저다. */
  packFace(characterId: string, outfit: string | null): string | null
  /** 그 캐릭터의 얼굴이나 생성 상태가 바뀌었다. */
  changed(characterId: string): void
  log(event: 'portrait.failed', detail: { kind: PortraitError; status: number }): void
  log(event: 'portrait.usage', detail: Usage): void
  request: ImageRequest
}

export class Portraits {
  private readonly jobs = new Map<string, AbortController>()
  private readonly errors = new Map<string, PortraitError>()

  constructor(private readonly deps: PortraitDeps) {}

  /** 화면에 보일 얼굴: 직접 정한 것, 팩, 자동으로 만든 것, 없으면 null(색 바탕과 첫 글자). */
  view(characterId: string, outfit: string | null): { face: string | null; portrait: Portrait } {
    const stored = this.stored(characterId)
    const portrait: Portrait = { ...NO_PORTRAIT, source: stored?.source ?? null,
      busy: this.jobs.has(characterId), error: this.errors.get(characterId) ?? null }
    const own = stored ? `pack://${FACE_HOST}/${characterId}?v=${stored.version}` : null
    const face = stored?.source === 'user' ? own : this.deps.packFace(characterId, outfit) ?? own
    return { face, portrait }
  }

  /** 저장한 이미지 파일. 주소의 id는 검사하고 쓴다. */
  file(characterId: string): Buffer | null {
    const folder = this.folder(characterId)
    if (!folder) return null
    try {
      return readFileSync(join(folder, PHOTO_FILE))
    } catch {
      return null
    }
  }

  /** 알림에 쓰는 이미지. 팩의 얼굴이 보이는 동안에는 없다. */
  icon(characterId: string, outfit: string | null): Buffer | null {
    return this.view(characterId, outfit).face?.startsWith(`pack://${FACE_HOST}/`) ? this.file(characterId) : null
  }

  /** 친구를 추가했다. 켜 두었고 키가 있고 아직 얼굴이 없으면 한 번 만든다. */
  async added(characterId: string): Promise<void> {
    if (!this.deps.auto() || !this.deps.hasKey()) return
    const pending = this.deps.pending()
    if (!pending.includes(characterId)) this.deps.setPending([...pending, characterId])
    await this.drain()
  }

  /** 기다리는 자동 생성을 시작한다. 엔진이 준비될 때도 부른다. */
  async drain(): Promise<void> {
    await Promise.all(this.deps.pending().map((characterId) => this.run(characterId, 'ai')))
  }

  /** "AI로 생성". 누를 때마다 요금이 청구된다. */
  generate(characterId: string): Promise<void> {
    return this.run(characterId, 'user')
  }

  /** 사용자가 고른 이미지. 만들던 것은 버린다. */
  save(characterId: string, bytes: Buffer): boolean {
    const image = this.deps.normalize(bytes)
    if (!image) return false
    this.stop(characterId)
    const saved = this.write(characterId, image, 'user')
    this.deps.changed(characterId)
    return saved
  }

  remove(characterId: string): void {
    this.stop(characterId)
    const folder = this.folder(characterId)
    if (folder && existsSync(folder)) {
      rmSync(join(folder, PHOTO_FILE), { force: true })
      this.writeMeta(folder, { tried: this.meta(folder).tried })
    }
    this.deps.changed(characterId)
  }

  /** 친구를 지우기 전. 늦게 온 결과는 버린다. */
  forget(characterId: string): void {
    this.stop(characterId)
  }

  /** 모든 데이터 삭제 전. */
  reset(): void {
    for (const characterId of [...this.jobs.keys()]) this.stop(characterId)
    this.errors.clear()
    this.deps.setPending([])
  }

  private stop(characterId: string): void {
    this.jobs.get(characterId)?.abort()
    this.jobs.delete(characterId)
    this.errors.delete(characterId)
    this.unqueue(characterId)
  }

  private unqueue(characterId: string): void {
    const pending = this.deps.pending()
    if (pending.includes(characterId)) this.deps.setPending(pending.filter((id) => id !== characterId))
  }

  private async run(characterId: string, source: PortraitSource): Promise<void> {
    if (this.jobs.has(characterId)) return
    const auto = source === 'ai'
    const folder = this.folder(characterId)
    if (!folder) return this.unqueue(characterId)
    // 첫 await 전에 자리를 잡아 두 번 부르지 않는다.
    const job = new AbortController()
    this.jobs.set(characterId, job)
    const current = () => this.jobs.get(characterId) === job
    try {
      const subject = await this.deps.describe(characterId)
      if (!current()) return
      if (subject === 'gone') return this.unqueue(characterId)
      if (!subject) {
        if (!auto) this.errors.set(characterId, 'failed')
        return // 자동 생성은 엔진이 준비되면 다시 온다.
      }
      if (auto) {
        this.unqueue(characterId)
        const meta = this.meta(folder)
        if (!this.deps.auto() || meta.tried || this.view(characterId, null).face) return
        // 부르기 전에 남긴다. 중간에 꺼져도 다시 청구되지 않는다. 남기지 못하면 부르지 않는다.
        if (!this.writeMeta(folder, { ...meta, tried: true })) return
      }
      this.errors.delete(characterId)
      const key = await this.deps.loadKey()
      if (!current()) return
      if (!key) throw new PortraitFailure('key')
      this.deps.changed(characterId)
      const received = await requestPortrait(key, portraitPrompt(subject), job.signal, this.deps.request)
      // 버리게 된 결과도 청구되므로 먼저 남긴다.
      if (received.usage) this.deps.log('portrait.usage', received.usage)
      if (!current()) return
      const image = this.deps.normalize(received.image)
      if (!image || !this.write(characterId, image, source)) throw new PortraitFailure('failed')
    } catch (error) {
      if (!current()) return
      const failure = error instanceof PortraitFailure ? error : new PortraitFailure('failed')
      this.errors.set(characterId, failure.kind)
      // 지시문·키·응답 본문은 남기지 않는다.
      this.deps.log('portrait.failed', { kind: failure.kind, status: failure.status })
    } finally {
      if (current()) {
        this.jobs.delete(characterId)
        this.deps.changed(characterId)
      }
    }
  }

  private folder(characterId: string): string | null {
    return CHARACTER_ID.test(characterId) ? join(this.deps.home(), characterId) : null
  }

  private stored(characterId: string): { source: PortraitSource; version: number } | null {
    const folder = this.folder(characterId)
    if (!folder) return null
    try {
      const version = Math.round(statSync(join(folder, PHOTO_FILE)).mtimeMs)
      return { source: this.meta(folder).source ?? 'ai', version }
    } catch {
      return null
    }
  }

  private meta(folder: string): Meta {
    try {
      return JSON.parse(readFileSync(join(folder, META_FILE), 'utf8')) as Meta
    } catch {
      return {}
    }
  }

  /** 폴더가 없으면(지운 친구) 만들지 않는다. */
  private writeMeta(folder: string, meta: Meta): boolean {
    return replace(join(folder, META_FILE), JSON.stringify(meta))
  }

  private write(characterId: string, image: Buffer, source: PortraitSource): boolean {
    const folder = this.folder(characterId)
    if (!folder || !replace(join(folder, PHOTO_FILE), image)) return false
    this.errors.delete(characterId)
    return this.writeMeta(folder, { ...this.meta(folder), source })
  }
}

function replace(path: string, data: string | Buffer): boolean {
  try {
    writeFileSync(`${path}.tmp`, data)
    renameSync(`${path}.tmp`, path)
    return true
  } catch {
    return false
  }
}
