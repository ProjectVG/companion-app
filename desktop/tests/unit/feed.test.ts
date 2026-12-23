import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Feed, type FeedDeps } from '../../src/main/feed/feed'
import { loadPhotos } from '../../src/main/pack/photos'
import { feedRequest } from '../../src/main/ipc/contract'
import { SettingsStore } from '../../src/main/settings/app-settings'
import { Store } from '../../src/main/state/store'
import { authorName, when } from '../../src/renderer/app/feed/format'
import type { EngineEvent } from '../../src/shared/engine-types'
import type { FeedList } from '../../src/shared/feed'

const pack = fileURLToPath(new URL('../../../engine/tests/fixtures/pack', import.meta.url))
const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function setup(change: Partial<FeedDeps> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'feed-'))
  dirs.push(dir)
  const settings = new SettingsStore(join(dir, 'app-settings.json'))
  settings.update({ onboarded: true })
  const deps = {
    hub: { control: vi.fn(), remove: vi.fn() }, settings, store: new Store(() => {}), packDir: pack,
    notify: vi.fn(), watching: () => false, blocked: () => false, ...change,
  }
  return { ...deps, feed: new Feed(deps) }
}

const posted = (at: string, type = 'sns.posted'): EngineEvent => ({ seq: 1, type, at })

describe('피드', () => {
  it('사진 id를 팩의 그림 주소와 설명으로 바꾸고 모르는 id는 뺀다', async () => {
    const { feed, hub } = setup()
    vi.mocked(hub.control).mockResolvedValue({ ok: true, data: { type: 'sns.list', locked: false, has_more: false,
      posts: [{ id: 'a', photo_ids: ['dust-01', '없는 사진'], caption: '글' }] } })
    const result = await feed.handle({ op: 'list', account: 'shop', limit: 30 })
    expect(result.ok && (result.data as FeedList).posts[0]!.photos)
      .toEqual([{ url: 'pack://pack/photos/dust-01.png', desc: expect.stringContaining('고양이') }])
    expect(hub.control).toHaveBeenCalledWith({ type: 'sns.list', account: 'shop', limit: 30 }, 'sns.list')
  })

  it('팩이 없으면 사진 없이 돈다', () => {
    expect(loadPhotos(null).photos).toEqual({})
    expect(loadPhotos(join(pack, '없는 폴더')).photos).toEqual({})
  })

  it('새 글은 점을 켜고, 알림은 설정을 켰을 때만 보낸다', () => {
    const off = setup()
    off.feed.accept([posted('2026-12-01T03:00:00+00:00')])
    expect(off.store.current.feed.unseen).toBe(true)
    expect(off.notify).not.toHaveBeenCalled()

    const on = setup()
    on.settings.update({ feedNotification: true })
    on.feed.accept([posted('2026-12-01T03:00:00+00:00'), posted('2026-12-01T03:01:00+00:00')])
    expect(on.notify).toHaveBeenCalledTimes(1)
    on.feed.accept([posted('2026-12-01T03:01:00+00:00')])
    expect(on.notify).toHaveBeenCalledTimes(1)
  })

  it('본 글은 다시 켜도 점을 켜지 않고, 전체 삭제 뒤에는 처음부터 센다', async () => {
    const first = setup()
    first.feed.accept([posted('2026-12-01T03:00:00+00:00')])
    await first.feed.handle({ op: 'seen' })
    expect(first.store.current.feed.unseen).toBe(false)
    const again = new Feed(first)
    again.accept([posted('2026-12-01T03:00:00+00:00')])
    expect(first.store.current.feed.unseen).toBe(false)
    again.reset()
    again.accept([posted('2026-12-01T03:00:00+00:00', 'sns.unlocked')])
    expect(first.store.current.feed.unseen).toBe(true)
  })

  it('방해 금지·전체 화면에서는 알리지 않는다', () => {
    const { feed, settings, notify } = setup({ blocked: () => true })
    settings.update({ feedNotification: true })
    feed.accept([posted('2026-12-01T03:00:00+00:00')])
    expect(notify).not.toHaveBeenCalled()
  })

  it('요청 검사: 빈 댓글과 긴 댓글은 거부한다', () => {
    const comment = (text: string) => feedRequest.safeParse({ op: 'comment', postId: 'p', text }).success
    expect([comment('좋아'), comment('  '), comment('가'.repeat(201))]).toEqual([true, false, false])
    expect(feedRequest.safeParse({ op: 'list', account: 'other', limit: 30 }).success).toBe(false)
  })

  it('시각과 작성자 표기', () => {
    const now = new Date(2026, 11, 15, 12, 0)
    expect(when(new Date(2026, 11, 15, 10, 0).toISOString(), now)).toBe('2시간 전')
    expect(when(new Date(2026, 11, 14, 23, 0).toISOString(), now)).toBe('어제')
    expect(when(new Date(2026, 11, 1, 9, 0).toISOString(), now)).toBe('12월 1일')
    expect([authorName('user', '지호'), authorName('seoha', '지호'), authorName('지은', '지호')]).toEqual(['나', '지호', '지은'])
  })
})
