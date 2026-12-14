/** 피드(engine-api L8)의 화면 계약. main이 팩의 그림 주소를 붙여 넘긴다. */
export type FeedAccount = 'shop' | 'personal'

export interface FeedPhoto {
  /** pack://pack/... 주소 */
  url: string
  desc: string
}

export interface FeedComment {
  id: string
  /** 'user' | 'seoha' | 주변 사람 이름 */
  author: string
  text: string
  at: string
  reply_to?: string
  /** 지울 때 쓰는 이벤트 번호. 내 댓글에만 쓴다. */
  seq?: number
}

export interface FeedPost {
  id: string
  account: FeedAccount
  at: string
  caption: string
  photos: FeedPhoto[]
  likes: number
  liked_by_user: boolean
  comments: FeedComment[]
}

export interface FeedList {
  locked: boolean
  posts: FeedPost[]
  has_more: boolean
}

export type FeedRequest =
  | { op: 'list'; account: FeedAccount; beforeId?: string; limit: number }
  | { op: 'like'; postId: string; liked: boolean }
  | { op: 'comment'; postId: string; text: string }
  /** 내 댓글 지우기. 서하의 답도 함께 지워진다. */
  | { op: 'remove'; seq: number }
  /** 피드를 보고 있다. 새 글 점을 지운다. */
  | { op: 'seen' }
  /** 개인 계정이 열렸다는 띠를 닫는다. */
  | { op: 'unlockSeen' }

export interface FeedResults {
  list: FeedList
  like: { likes: number; liked_by_user: boolean }
  comment: null
  remove: null
  seen: null
  unlockSeen: null
}
