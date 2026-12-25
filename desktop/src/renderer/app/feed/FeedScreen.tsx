/** 피드(screens.md 4절): 두 계정, 좋아요·댓글. 새 글·댓글 이벤트가 오면 다시 읽는다. */
import { PRIMARY_ROOM, primaryRoom } from '../../../shared/rooms'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { FeedAccount, FeedList, FeedPost, FeedRequest, FeedResults } from '../../../shared/feed'
import type { MainState } from '../../../shared/ipc'
import { Avatar } from '../../shared/ui/Avatar'
import { Confirm } from '../../shared/ui/Confirm'
import { Icon } from '../../shared/ui/Icon'
import { josa } from '../../../shared/names'
import { useNames } from '../../shared/names'
import { isPlaceholder } from '../placeholder'
import { authorName, when } from './format'

const PAGE = 30
const accounts = (character: string): Record<FeedAccount, { name: string; face: string }> => ({
  shop: { name: '느린 서가', face: '서가' },
  personal: { name: character, face: Array.from(character)[0] ?? '' },
})
/** 글 하나의 사진 비율 한계(인스타그램과 같이 세로 4:5, 가로 1.91:1). */
const smooth = (): ScrollBehavior => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth')
const RATIO = { min: 4 / 5, max: 1.91 }

async function ask<R extends FeedRequest>(request: R): Promise<FeedResults[R['op']] | { error: string }> {
  const result = await window.companion.feed!.request(request)
  return result.ok ? result.data : { error: result.error.userMessage }
}

const failed = (value: unknown): value is { error: string } =>
  typeof value === 'object' && value !== null && 'error' in value

export function FeedScreen({ state, profile }: { state: MainState; profile: string | null }) {
  const { character } = useNames()
  const ACCOUNTS = accounts(character)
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
  useEffect(() => { if (ready) reload() }, [ready, primaryRoom(state).conversation.sessionEpoch, reload])
  useEffect(() => window.companion.conv!.onEvents((events, roomId) => {
    if (roomId !== PRIMARY_ROOM) return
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
            <Avatar src={id === 'personal' ? profile : null} name={ACCOUNTS[id].face} size={24} />
            {ACCOUNTS[id].name}
          </button>
        ))}
      </div>
      {personalOpen && !state.feed.unlockSeen && (
        <div className="banner" role="status">
          <span>{josa(character, '이/가')} 친구 요청을 받아 줬어요.</span>
          <button type="button" onClick={() => open('personal')}>보러 가기</button>
        </div>
      )}
      {error && <p className="note" role="alert">{error}</p>}
      {!feed && !error && <div className="skeleton" aria-label="불러오는 중" role="status"><i /><i /></div>}
      {feed?.posts.length === 0 && (
        <div className="feed-empty">
          <span><Icon name="image" size={28} /></span>
          <h2>아직 올라온 글이 없어요</h2>
          <p>{ACCOUNTS[account].name}이 사진을 올리면 여기에 보여요.</p>
        </div>
      )}
      {feed?.posts.map((post) => (
        <Post key={post.id} post={post} face={post.account === 'personal' ? profile : null} onLike={() => void like(post)}
          onComment={(text) => comment(post.id, text)} onRemove={setRemoving} />
      ))}
      {feed?.has_more && (
        <button type="button" className="more" onClick={() => { shown.current[account] += PAGE; void load(account) }}>
          이전 글 더 보기
        </button>
      )}
      {removing !== null && (
        <Confirm title="댓글을 지울까요?" confirm="지우기" onCancel={() => setRemoving(null)}
          onConfirm={() => void remove(removing)}>
          <p>내 댓글과 거기에 달린 {character}의 답이 지워져요. 되돌릴 수 없어요.</p>
        </Confirm>
      )}
    </div>
  )
}

/** 사진 한 장 틀. 원본 비율을 지키되 한계 안으로 자르고, 불러오는 동안·실패했을 때는 흐린 그라데이션을 보인다. */
function Frame({ photos, onLike }: { photos: FeedPost['photos']; onLike: () => void }) {
  // 자리 표시 사진은 1:1의 옅은 빈 칸. 진짜 사진은 원본 비율을 따른다.
  const holder = photos.every((photo) => isPlaceholder(photo.desc))
  const [ratio, setRatio] = useState(holder ? 1 : 4 / 3)
  const [index, setIndex] = useState(0)
  const [broken, setBroken] = useState<ReadonlySet<string>>(new Set())
  const [burst, setBurst] = useState(0)
  const track = useRef<HTMLDivElement>(null)
  const clamped = holder ? 1 : Math.min(RATIO.max, Math.max(RATIO.min, ratio))

  return (
    <div className="frame" style={{ aspectRatio: String(clamped) }}
      onDoubleClick={() => { onLike(); setBurst((count) => count + 1) }}>
      <div className="track" ref={track}
        onScroll={() => setIndex(Math.round(track.current!.scrollLeft / track.current!.clientWidth))}>
        {photos.map((photo, at) => (
          <div key={photo.url} className="slide">
            {isPlaceholder(photo.desc)
              ? <span className="holder" role="img" aria-label={photo.desc}><Icon name="image" size={36} /></span>
              : broken.has(photo.url)
              ? <span className="gone"><Icon name="image-off" size={28} /><span>사진을 불러오지 못했어요</span></span>
              : <img src={photo.url} alt={photo.desc} draggable={false}
                  onLoad={at === 0 ? (event) => setRatio(event.currentTarget.naturalWidth / event.currentTarget.naturalHeight) : undefined}
                  onError={() => setBroken((set) => new Set(set).add(photo.url))} />}
          </div>
        ))}
      </div>
      {photos.length > 1 && (
        <>
          <span className="count" aria-hidden="true">{index + 1}/{photos.length}</span>
          <span className="dots-nav" aria-hidden="true">
            {photos.map((photo, at) => <i key={photo.url} data-on={at === index} />)}
          </span>
          {index > 0 && <button type="button" className="step prev" aria-label="이전 사진"
            onClick={() => track.current!.scrollBy({ left: -track.current!.clientWidth, behavior: smooth() })}><Icon name="chevron-left" size={18} /></button>}
          {index < photos.length - 1 && <button type="button" className="step next" aria-label="다음 사진"
            onClick={() => track.current!.scrollBy({ left: track.current!.clientWidth, behavior: smooth() })}><Icon name="chevron-right" size={18} /></button>}
        </>
      )}
      {burst > 0 && <svg key={burst} className="burst" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" /></svg>}
    </div>
  )
}

function Post({ post, face, onLike, onComment, onRemove }: {
  post: FeedPost
  face: string | null
  onLike: () => void
  onComment: (text: string) => Promise<boolean>
  onRemove: (seq: number) => void
}) {
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [open, setOpen] = useState(false)
  const [more, setMore] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const { character } = useNames()
  const account = accounts(character)[post.account]
  const authors = new Map(post.comments.map((comment) => [comment.id, comment.author]))
  const longCaption = post.caption.length > 90 || post.caption.split('\n').length > 2
  // 접힌 동안은 가장 최근 댓글 하나만 미리 보인다.
  const shownComments = open ? post.comments : post.comments.slice(-1)

  async function submit() {
    if (!text.trim() || sending) return
    setSending(true)
    if (await onComment(text.trim())) {
      setText('')
      setOpen(true)
    }
    setSending(false)
  }

  return (
    <article className="post" aria-label={`${account.name}의 글, ${when(post.at)}`}>
      <div className="who">
        <Avatar src={face} name={account.face} size={36} />
        <div>
          <b>{account.name}</b>
          <time dateTime={post.at} title={new Date(post.at).toLocaleString('ko-KR')}>{when(post.at)}</time>
        </div>
      </div>
      {post.photos.length > 0 && <Frame photos={post.photos} onLike={() => { if (!post.liked_by_user) onLike() }} />}
      <div className="acts">
        <button type="button" className="like" aria-pressed={post.liked_by_user}
          aria-label={post.liked_by_user ? '좋아요 취소' : '좋아요'} onClick={onLike}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" /></svg>
        </button>
        <button type="button" className="chat-btn" aria-label="댓글 쓰기" onClick={() => { setOpen(true); field.current?.focus() }}>
          <Icon name="message-circle" size={22} />
        </button>
      </div>
      <p className="likes" aria-live="polite">좋아요 {post.likes}개</p>
      <p className={`post-caption${more ? ' open' : ''}`}>
        <b>{account.name}</b> {post.caption}
      </p>
      {longCaption && !more && <button type="button" className="quiet more-btn" onClick={() => setMore(true)}>더 보기</button>}
      {post.comments.length > 1 && !open && (
        <button type="button" className="quiet all" onClick={() => setOpen(true)}>댓글 {post.comments.length}개 모두 보기</button>
      )}
      <ul className="comments" aria-live="polite">
        {shownComments.map((comment) => (
          <li key={comment.id}>
            <span className={comment.author === 'seoha' ? 'voice' : undefined}>
              <b>{authorName(comment.author, character)}</b>{' '}
              {comment.reply_to && authors.has(comment.reply_to) && <em>@{authorName(authors.get(comment.reply_to)!, character)} </em>}
              {comment.text}
            </span>
            {comment.author === 'user' && comment.seq !== undefined && (
              <button type="button" className="quiet" onClick={() => onRemove(comment.seq!)}>지우기</button>
            )}
          </li>
        ))}
      </ul>
      <form onSubmit={(event) => { event.preventDefault(); void submit() }}>
        <input ref={field} value={text} maxLength={200} placeholder="댓글 달기…" aria-label="댓글"
          onChange={(event) => setText(event.target.value)}
          // 한글 조합 중의 Enter는 보내지 않는다.
          onKeyDown={(event) => { if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault() }} />
        <button type="submit" className="quiet" disabled={sending || !text.trim()}>게시</button>
      </form>
    </article>
  )
}
