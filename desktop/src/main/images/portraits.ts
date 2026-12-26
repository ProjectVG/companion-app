/**
 * 캐릭터 프로필 이미지(docs/desktop/design/portraits.md). 이미지 모듈의 첫 손님이다.
 *
 * 요금: 자동 생성은 친구를 추가했을 때만 시작하고, 부르기 전에 표시를 남겨 캐릭터마다 한 번만 시도한다.
 * electron에 기대지 않아 시험에서 그대로 쓴다.
 */
import { NO_PORTRAIT, type Portrait, type PortraitSource } from '../../shared/portrait'
import type { Art } from './art'
import { ImageJobs, type JobDeps } from './jobs'
import { ImageLibrary, FACE_HOST } from './library'
import { ImageFailure, openAiImages, type ImageRequest } from './provider'
import { pickLooks, pickVariation, PURPOSES, recipe, type Subject } from './recipe'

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
  /** 앱에 담긴 그림. */
  art: Art
  /** 그 캐릭터의 얼굴이나 생성 상태가 바뀌었다. */
  changed(characterId: string): void
  used: JobDeps['used']
  log: JobDeps['log']
  request: ImageRequest
  /** 시험에서 조합을 정한다. */
  random?: () => number
}

export class Portraits {
  private readonly jobs: ImageJobs
  readonly library: ImageLibrary

  constructor(private readonly deps: PortraitDeps) {
    this.library = new ImageLibrary(() => deps.home())
    this.jobs = new ImageJobs({ loadKey: () => deps.loadKey(), provider: openAiImages(deps.request),
      used: (usage) => deps.used(usage), changed: (id) => deps.changed(id), log: deps.log })
  }

  /** 화면에 보일 얼굴: 직접 정한 것, 팩, 자동으로 만든 것, 없으면 null(색 바탕과 첫 글자). */
  view(characterId: string, outfit: string | null): { face: string | null; portrait: Portrait } {
    const stored = this.library.stored(characterId)
    const portrait: Portrait = { ...NO_PORTRAIT, source: stored?.source ?? null,
      busy: this.jobs.busy(characterId), error: this.jobs.error(characterId) }
    const own = stored?.url ?? null
    const face = stored?.source === 'user' ? own : this.deps.packFace(characterId, outfit) ?? own
    return { face, portrait }
  }

  /** 저장한 이미지 파일. */
  file(characterId: string): Buffer | null {
    return this.library.photo(characterId)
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
    const saved = this.library.savePicked(characterId, image)
    this.deps.changed(characterId)
    return saved
  }

  remove(characterId: string): void {
    this.stop(characterId)
    this.library.remove(characterId)
    this.deps.changed(characterId)
  }

  /** 친구를 지우기 전. 늦게 온 결과는 버린다. */
  forget(characterId: string): void {
    this.stop(characterId)
  }

  /** 모든 데이터 삭제 전. */
  reset(): void {
    this.jobs.cancelAll()
    this.deps.setPending([])
  }

  private stop(characterId: string): void {
    this.jobs.cancel(characterId)
    this.unqueue(characterId)
  }

  private unqueue(characterId: string): void {
    const pending = this.deps.pending()
    if (pending.includes(characterId)) this.deps.setPending(pending.filter((id) => id !== characterId))
  }

  private async run(characterId: string, source: PortraitSource): Promise<void> {
    if (this.jobs.busy(characterId)) return
    const auto = source === 'ai'
    if (!this.library.folder(characterId)) return this.unqueue(characterId)
    await this.jobs.run(characterId, 'portrait', async (job) => {
      const subject = await this.deps.describe(characterId)
      if (!job.current()) return
      if (subject === 'gone') return this.unqueue(characterId)
      if (!subject) {
        if (!auto) this.jobs.fail(characterId, 'failed')
        return // 자동 생성은 엔진이 준비되면 다시 온다.
      }
      if (auto) {
        this.unqueue(characterId)
        if (!this.deps.auto() || this.library.meta(characterId).tried || this.view(characterId, null).face) return
        // 부르기 전에 남긴다. 중간에 꺼져도 다시 청구되지 않는다. 남기지 못하면 부르지 않는다.
        if (!this.library.markTried(characterId)) return
      }
      this.jobs.clearError(characterId)
      const variation = pickVariation(PURPOSES.portrait.vary, subject.mood, this.library.meta(characterId).variation, this.deps.random)
      const looks = subject.appearance ? undefined : this.lockedLooks(characterId)
      const received = await job.generate(recipe('portrait', { subject, looks, variation,
        style: this.deps.art.style() ?? undefined, face: this.base(characterId, subject) ?? undefined }))
      if (!received) return
      const image = this.deps.normalize(received)
      if (!image || !this.library.saveDrawn(characterId, image, source, variation)) throw new ImageFailure('failed')
    })
  }

  /** 늘 같은 사람이 나오게 넣는 그림: 앱에 담긴 기준 얼굴, 없으면 처음 만든 AI 얼굴. */
  private base(characterId: string, subject: Subject): Buffer | null {
    return (subject.base ? this.deps.art.character(subject.base) : null) ?? this.library.face(characterId)
  }

  /** 외모가 비어 있는 캐릭터는 처음 한 번만 정하고 계속 그대로 쓴다. */
  private lockedLooks(characterId: string): string {
    const kept = this.library.looks(characterId)
    if (kept) return kept
    const looks = pickLooks(this.deps.random)
    if (!this.library.saveLooks(characterId, looks)) throw new ImageFailure('failed')
    return looks
  }
}
