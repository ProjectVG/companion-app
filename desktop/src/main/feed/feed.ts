/** 피드 요청을 엔진으로 넘기고, 팩의 그림을 붙이고, 새 글 점과 알림을 맡는다. electron에 기대지 않는다. */
import type { EngineEvent } from '../../shared/engine-types'
import type { FeedList, FeedPhoto, FeedRequest } from '../../shared/feed'
import type { Result } from '../../shared/ipc'
import type { EventHub } from '../hub/events'
import { loadPhotos } from '../pack/photos'
import type { SettingsStore } from '../settings/app-settings'
import type { Store } from '../state/store'

export interface FeedDeps {
  hub: Pick<EventHub, 'control' | 'remove'>
  settings: SettingsStore
  store: Store
  packDir: string | null
  /** 팩 사진 설명의 이름 표식을 채울 이름. */
  characterName?(): string
  /** 서하의 새 글 알림. 설정이 켜져 있고 창을 보지 않을 때만 부른다. */
  notify(): void
  watching(): boolean
  blocked(): boolean
}

type RawPost = Omit<FeedList['posts'][number], 'photos'> & { photo_ids: string[] }

export class Feed {
  private photos: Record<string, FeedPhoto> = {}
  /** 지금까지 받은 새 글·열림 사건 중 가장 늦은 시각. */
  private latest = 0

  constructor(private readonly deps: FeedDeps) {
    this.reloadPhotos()
  }

  /** 팩이 바뀌면 그림 목록을 다시 읽는다. */
  reloadPhotos(): void {
    this.photos = loadPhotos(this.deps.packDir, this.deps.characterName?.()).photos
  }

  async handle(request: FeedRequest): Promise<Result<unknown>> {
    const { hub } = this.deps
    switch (request.op) {
      case 'list': {
        const result = await hub.control({ type: 'sns.list', account: request.account, limit: request.limit,
          ...(request.beforeId ? { before_id: request.beforeId } : {}) }, 'sns.list')
        if (!result.ok) return result
        const data: FeedList = {
          locked: result.data.locked as boolean,
          has_more: result.data.has_more as boolean,
          posts: (result.data.posts as RawPost[]).map(({ photo_ids, ...post }) => ({ ...post,
            photos: photo_ids.flatMap((id) => this.photos[id] ?? []) })),
        }
        return { ok: true, data }
      }
      case 'like':
        return hub.control({ type: 'sns.like', post_id: request.postId, liked: request.liked }, 'sns.like')
      case 'comment': {
        const result = await hub.control({ type: 'sns.comment', post_id: request.postId, text: request.text }, 'sns.comment')
        return result.ok ? { ok: true, data: null } : result
      }
      case 'remove':
        return hub.remove(request.seq)
      case 'seen':
        if (this.latest) this.deps.settings.update({ feedSeenAt: new Date(this.latest).toISOString() })
        this.deps.store.update('feed', { unseen: false })
        return { ok: true, data: null }
      case 'unlockSeen':
        this.deps.settings.update({ feedUnlockSeen: true })
        this.deps.store.update('feed', { unlockSeen: true })
        return { ok: true, data: null }
    }
  }

  /** 새 글은 레일의 점으로, 설정을 켰으면 알림으로도 알린다. 이미 본 것은 다시 알리지 않는다. */
  accept(events: EngineEvent[]): void {
    const seen = Date.parse(this.deps.settings.current.feedSeenAt) || 0
    let fresh = false
    let posted = false
    for (const event of events) {
      if (event.type !== 'sns.posted' && event.type !== 'sns.unlocked') continue
      const at = Date.parse(event.at)
      if (at <= seen || at <= this.latest) continue
      this.latest = at
      fresh = true
      posted ||= event.type === 'sns.posted'
    }
    if (!fresh) return
    this.deps.store.update('feed', { unseen: true })
    const { settings } = this.deps
    if (posted && settings.current.feedNotification && settings.current.onboarded
        && !this.deps.watching() && !this.deps.blocked()) this.deps.notify()
  }

  /** 전체 삭제 뒤. 본 시각과 띠 기록을 처음으로 돌린다. */
  reset(): void {
    this.latest = 0
    this.deps.settings.update({ feedSeenAt: '', feedUnlockSeen: false })
    this.deps.store.replace('feed', { unseen: false, unlockSeen: false })
  }
}
