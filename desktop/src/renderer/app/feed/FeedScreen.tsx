/** 피드(screens.md 4절): 두 계정, 좋아요·댓글. 새 글·댓글 이벤트가 오면 다시 읽는다. */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { FeedAccount, FeedList, FeedPost, FeedRequest, FeedResults } from '../../../shared/feed'
import type { MainState } from '../../../shared/ipc'
import { Confirm } from '../../shared/ui/Confirm'
import { authorName, when } from './format'

const PAGE = 30
const ACCOUNTS: Record<FeedAccount, { name: string; face: string }> = {
  shop: { name: '느린 서가', face: '서가' },
  personal: { name: '서하', face: '서' },
}

async function ask<R extends FeedRequest>(request: R): Promise<FeedResults[R['op']] | { error: string }> {
  const result = await window.companion.feed!.request(request)
  return result.ok ? result.data : { error: result.error.userMessage }
}

const failed = (value: unknown): value is { error: string } =>
  typeof value === 'object' && value !== null && 'error' in value

export function FeedScreen({ state }: { state: MainState }) {
  const [account, setAccount] = useState<FeedAccount>('shop')
  const [feeds, setFeeds] = useState<Partial<Record<FeedAccount, FeedList>>>({})
  const [error, setError] = useState('')
  const [removing, setRemoving] = useState<number | null>(null)
  /** 계정별로 지금까지 펼친 글 수. 다시 읽을 때 같은 만큼 읽는다. */
  const shown = useRef<Record<FeedAccount, number>>({ shop: PAGE, personal: PAGE })

  const load = useCallback(async (which: FeedAccount) => {
    let posts: FeedPost[] = []
    for (;;) {
      const page: FeedList | { error: string } = await ask({ op: 'list', account: which, limit: PAGE,
        beforeId: posts.at(-1)?.id })
      if (failed(page)) return setError(page.error)
      posts = [...posts, ...page.posts]
      if (!page.has_more || posts.length >= shown.current[which]) {
        setError('')
        return setFeeds((previous) => ({ ...previous, [which]: { ...page, posts } }))
      }
    }
  }, [])
  const reload = useCallback(() => void Promise.all([load('shop'), load('personal')]), [load])

  const ready = state.engine.phase === 'ready' || state.engine.phase === 'warming'
  useEffect(() => { if (ready) reload() }, [ready, state.engine.sessionEpoch, reload])
  useEffect(() => window.companion.conv!.onEvents((events) => {
    if (events.some((event) => event.type.startsWith('sns.') || event.type === 'history.redacted')) reload()
  }), [reload])
  useEffect(() => { if (state.feed.unseen) void ask({ op: 'seen' }) }, [state.feed.unseen])

  const feed = feeds[account]
  const personalOpen = feeds.personal?.locked === false

  /** 개인 계정을 한 번 열면 친구 요청 띠는 닫힌다. */
  function open(id: FeedAccount) {
    setAccount(id)
    if (id === 'personal' && !state.feed.unlockSeen) void ask({ op: 'unlockSeen' })
  }

  function patch(id: string, change: Partial<FeedPost>) {
    setFeeds((previous) => ({ ...previous, [account]: previous[account] && { ...previous[account],
      posts: previous[account].posts.map((post) => (post.id === id ? { ...post, ...change } : post)) } }))
  }

  async function like(post: FeedPost) {
    const result = await ask({ op: 'like', postId: post.id, liked: !post.liked_by_user })
    if (failed(result)) return setError(result.error)
    patch(post.id, { likes: result.likes, liked_by_user: result.liked_by_user })
  }

  async function comment(postId: string, text: string): Promise<boolean> {
    const result = await ask({ op: 'comment', postId, text })
    if (failed(result)) {
      setError(result.error)
      return false
    }
    await load(account)
    return true
  }

  async function remove(seq: number) {
    setRemoving(null)
    const result = await ask({ op: 'remove', seq })
    if (failed(result)) return setError(result.error)
    await load(account)
  }

  return (
    <div className="feed">
      <div className="tabs" role="tablist" aria-label="계정">
        {(Object.keys(ACCOUNTS) as FeedAccount[]).filter((id) => id === 'shop' || personalOpen).map((id) => (
          <button key={id} type="button" role="tab" className="quiet" aria-selected={account === id}
            onClick={() => open(id)}>
            {ACCOUNTS[id].name}
          </button>
        ))}
      </div>
      {personalOpen && !state.feed.unlockSeen && (
        <div className="banner" role="status">
          <span>서하가 친구 요청을 받아 줬어요.</span>
          <button type="button" onClick={() => open('personal')}>보러 가기</button>
        </div>
      )}
      {error && <p className="note" role="alert">{error}</p>}
      {!feed && !error && <p className="note">불러오는 중…</p>}
      {feed?.posts.length === 0 && <p className="note">아직 올라온 글이 없어요.</p>}
      {feed?.posts.map((post) => (
        <Post key={post.id} post={post} onLike={() => void like(post)} onComment={(text) => comment(post.id, text)}
          onRemove={setRemoving} />
      ))}
      {feed?.has_more && (
        <button type="button" className="more" onClick={() => { shown.current[account] += PAGE; void load(account) }}>
          이전 글 더 보기
        </button>
      )}
      {removing !== null && (
        <Confirm title="댓글을 지울까요?" confirm="지우기" onCancel={() => setRemoving(null)}
          onConfirm={() => void remove(removing)}>
          <p>내 댓글과 거기에 달린 서하의 답이 지워져요. 되돌릴 수 없어요.</p>
        </Confirm>
      )}
    </div>
  )
}

function Post({ post, onLike, onComment, onRemove }: {
  post: FeedPost
  onLike: () => void
  onComment: (text: string) => Promise<boolean>
  onRemove: (seq: number) => void
}) {
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const account = ACCOUNTS[post.account]
  const authors = new Map(post.comments.map((comment) => [comment.id, comment.author]))

  async function submit() {
    if (!text.trim() || sending) return
    setSending(true)
    if (await onComment(text.trim())) setText('')
    setSending(false)
  }

  return (
    <article className="post" aria-label={`${account.name}의 글, ${when(post.at)}`}>
      <div className="who">
        <span className="face" data-account={post.account} aria-hidden="true">{account.face}</span>
        <div>
          <b>{account.name}</b>
          <time dateTime={post.at} title={new Date(post.at).toLocaleString('ko-KR')}>{when(post.at)}</time>
        </div>
      </div>
      {post.photos.length > 0 && (
        <div className="photos" data-count={post.photos.length}>
          {post.photos.map((photo) => <img key={photo.url} src={photo.url} alt={photo.desc} />)}
        </div>
      )}
      <p className="caption">{post.caption}</p>
      <div className="acts">
        <button type="button" className="like" aria-pressed={post.liked_by_user} aria-label={`좋아요 ${post.likes}개`}
          onClick={onLike}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" /></svg>
          <span>{post.likes}</span>
        </button>
        <span>댓글 {post.comments.length}</span>
      </div>
      <ul className="comments" aria-live="polite">
        {post.comments.map((comment) => (
          <li key={comment.id}>
            <b>{authorName(comment.author)}</b>
            <span className={comment.author === 'seoha' ? 'voice' : undefined}>
              {comment.reply_to && authors.has(comment.reply_to) && `@${authorName(authors.get(comment.reply_to)!)} `}
              {comment.text}
            </span>
            {comment.author === 'user' && comment.seq !== undefined && (
              <button type="button" className="quiet" onClick={() => onRemove(comment.seq!)}>지우기</button>
            )}
          </li>
        ))}
      </ul>
      <form onSubmit={(event) => { event.preventDefault(); void submit() }}>
        <input value={text} maxLength={200} placeholder="댓글 달기…" aria-label="댓글"
          onChange={(event) => setText(event.target.value)}
          // 한글 조합 중의 Enter는 보내지 않는다.
          onKeyDown={(event) => { if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault() }} />
        <button type="submit" disabled={sending || !text.trim()}>달기</button>
      </form>
    </article>
  )
}
