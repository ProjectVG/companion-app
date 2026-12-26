/**
 * 엔진 이벤트를 화면의 대화 줄로 바꾼다(screens.md 2절). 순수 함수라 시험에서 그대로 쓴다.
 * 줄은 대화상 시각(at) 순이다. 따라잡기로 과거 시각에 들어온 말은 그 자리에 끼워진다.
 */
import type { EngineEvent } from '../../../shared/engine-types'

export interface ChatMessage {
  key: string
  seq: number
  from: 'you' | 'seoha'
  at: string
  text: string
  /** 서하가 아직 읽지 않은 내 말(amber 1). */
  unread: boolean
  redacted: boolean
  /** 놀러 가서 나눈 말이면 'visit'. 메시지 화면은 묶음으로 접는다. */
  channel?: string
  /** 방문 장소(shop, home). 모르면 없다. */
  place?: string
  /** 사진 말풍선이면 팩의 사진 id(text는 비어 있다). */
  photoId?: string
  /** 사용자가 보낸 사진 묶음(text는 비어 있다). 설명은 답한 뒤에 붙는다. */
  images?: { id: string; description?: string }[]
  /** 통화에서 오간 말. 통화 줄을 펼쳐야 보인다. */
  call?: boolean
}

/** 통화 한 번(받았거나 놓쳤거나 거절한 것). */
export interface CallRecord {
  sessionId: string
  at: string
  status: 'active' | 'ended' | 'missed' | 'declined'
  video: boolean
  durationS: number
}

/** 아직 엔진의 input.accepted를 받지 못했거나 보내지 못한 내 말. */
export interface OutgoingMessage {
  id: string
  text: string
  photos?: { id: string; bytes: Uint8Array; url: string; name: string }[]
  at: string
  failed: boolean
}

export type Row =
  | { kind: 'date'; key: string; at: string }
  | { kind: 'message'; key: string; message: ChatMessage; first: boolean; last: boolean }
  | { kind: 'outgoing'; key: string; outgoing: OutgoingMessage; first: boolean; last: boolean }
  | { kind: 'typing'; key: string; first: boolean }
  | { kind: 'call'; key: string; call: CallRecord; count: number; seqs: number[]; open: boolean }
  /** 놀러 가서 나눈 말 묶음(screens.md 2절). 열면 그 아래에 말 줄이 이어진다. */
  | { kind: 'bundle'; key: string; at: string; place?: string; seqs: number[]; open: boolean }

export interface TurnStatus {
  /** 서하가 답을 만드는 중. */
  running: boolean
  /** 가장 최근 턴이 실패로 끝났으면 그 정보. */
  failed: { turnId: string; attempt: number; retryable: boolean; detail?: string } | null
}

const MESSAGE_TYPES = new Set(['input.accepted', 'reply.completed', 'proactive.sent'])
const GROUP_MS = 60_000
/** 이만큼 떨어진 방문의 말은 다른 묶음이다. */
const BUNDLE_MS = 10 * 60_000

export function mergeEvents(previous: EngineEvent[], fresh: EngineEvent[]): EngineEvent[] {
  const bySeq = new Map(previous.map((event) => [event.seq, event]))
  for (const event of fresh) bySeq.set(event.seq, event)
  // 지움·잘림 표식은 이미 받은 원본을 고쳐야 한다(SSE는 원본을 다시 보내지 않는다).
  for (const event of fresh) {
    if (event.target_seq === undefined) continue
    const target = bySeq.get(event.target_seq)
    if (!target) continue
    if (event.type === 'history.redacted') {
      bySeq.set(target.seq, { ...target, text: undefined, messages: undefined, images: undefined, redacted: true })
    } else if (event.type === 'image.described' && !target.redacted && event.images?.length) {
      const described = new Map(event.images.map((image) => [image.id, image.description]))
      bySeq.set(target.seq, { ...target,
        images: target.images?.map((image) => ({ ...image, description: described.get(image.id) ?? image.description })) })
    } else if (event.type === 'reply.truncated') {
      bySeq.set(target.seq, truncate(target, event.message_index ?? 0, event.chars ?? 0))
    }
  }
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq)
}

function truncate(event: EngineEvent, messageIndex: number, chars: number): EngineEvent {
  const parts = (event.messages ?? [{ message_id: '', index: 0, text: event.text ?? '' }])
    .filter((part) => part.index <= messageIndex)
    .map((part) => (part.index === messageIndex ? { ...part, text: [...part.text].slice(0, chars).join('') } : part))
    .filter((part) => part.text)
  return { ...event, text: parts.map((part) => part.text).join('\n'), messages: event.messages ? parts : undefined,
    truncated: true }
}

export function toMessages(events: EngineEvent[]): ChatMessage[] {
  const read = new Set(events.flatMap((event) => (event.type === 'message.read' ? event.message_ids ?? [] : [])))
  // 읽음이 없는 옛 기록(표시 기능 이전, 직접 채널)은 답이 뒤에 있으면 읽은 것으로 본다.
  const answered = new Set(events.flatMap((event) =>
    event.type === 'reply.completed' ? (Array.isArray(event.reply_to) ? event.reply_to : []) : []))
  const messages: ChatMessage[] = []
  for (const event of events) {
    if (!MESSAGE_TYPES.has(event.type)) continue
    const from = event.type === 'input.accepted' ? 'you' : 'seoha'
    const place = event.place ?? event.context?.place
    const base = { seq: event.seq, at: event.at, from, redacted: event.redacted ?? false,
      ...(event.channel === 'call' ? { call: true } : {}),
      ...(event.channel === 'visit' ? { channel: 'visit', ...(place ? { place } : {}) } : {}) } as const
    const id = event.message_id ?? ''
    const unread = from === 'you' && event.channel === 'messenger' && !read.has(id) && !answered.has(id)
    const images = !base.redacted && from === 'you' && event.images?.length ? event.images : null
    // 사진은 글 위의 말풍선 하나다. 사진만 보냈으면 글 말풍선은 없다.
    if (images) messages.push({ ...base, key: `${event.seq}:images`, text: '', unread, images })
    const parts = !base.redacted && event.messages ? event.messages.map((part) => part.text)
      : images && !event.text ? [] : [event.text ?? '']
    parts.forEach((text, index) => messages.push({ ...base, key: `${event.seq}:${index}`, text, unread }))
    if (!base.redacted) {
      for (const item of event.attachments ?? []) {
        messages.push({ ...base, key: `${event.seq}:photo:${item.photo_id}`, text: '', unread, photoId: item.photo_id })
      }
    }
  }
  return messages.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.seq - b.seq)
}

export function toCalls(events: EngineEvent[]): CallRecord[] {
  const calls = new Map<string, CallRecord>()
  for (const event of events) {
    const id = event.session_id
    if (!id || !event.type.startsWith('call.')) continue
    const known = calls.get(id)
    if (event.type === 'call.started') {
      calls.set(id, { sessionId: id, at: event.at, status: 'active', video: !!event.video, durationS: 0 })
    } else if (event.type === 'call.ended') {
      const durationS = event.duration_s ?? 0
      // 앞쪽이 잘려 시작이 없으면 끝 시각에서 되짚는다.
      const at = known?.at ?? new Date(Date.parse(event.at) - durationS * 1000).toISOString()
      calls.set(id, { sessionId: id, at, status: 'ended', video: known?.video ?? false, durationS })
    } else if (event.type === 'call.missed' || event.type === 'call.declined') {
      calls.set(id, { sessionId: id, at: event.at, status: event.type === 'call.missed' ? 'missed' : 'declined',
        video: false, durationS: 0 })
    }
  }
  return [...calls.values()]
}

export function turnStatus(events: EngineEvent[]): TurnStatus {
  let status: TurnStatus = { running: false, failed: null }
  for (const event of events) {
    if (event.channel === 'call') continue // 통화의 생성·실패는 통화 창에서 다룬다.
    if (event.type === 'turn.started' || event.type === 'turn.retry_accepted') {
      status = { running: true, failed: null }
    } else if (event.type === 'reply.completed') {
      status = { running: false, failed: null }
    } else if (event.type === 'turn.failed') {
      status = { running: false, failed: { turnId: event.turn_id!, attempt: event.attempt!,
        retryable: event.retryable ?? false, detail: event.detail_code ?? event.code } }
    } else if (event.type === 'input.accepted' || event.type === 'turn.scheduled') {
      // 새 말이 들어오면 지난 실패 안내는 접는다.
      status = { ...status, failed: null }
    }
  }
  return status
}

export function buildRows(all: ChatMessage[], outgoing: OutgoingMessage[], typing: boolean,
  opened: ReadonlySet<string> = new Set(), calls: CallRecord[] = []): Row[] {
  type Item = { at: string; from: 'you' | 'seoha' }
    & ({ message: ChatMessage } | { outgoing: OutgoingMessage } | { call: CallRecord; count: number; seqs: number[] })
  // 통화 중의 말은 그 통화 줄 아래에 접는다. 어느 통화인지 모르면 그대로 보인다.
  const started = [...calls].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  const inside = new Map<string, ChatMessage[]>()
  const messages: ChatMessage[] = []
  for (const message of all) {
    const at = Date.parse(message.at)
    const call = message.call
      ? [...started].reverse().find((entry) => Date.parse(entry.at) <= at && (entry.status === 'active' || entry.status === 'ended'))
      : undefined
    if (!call) messages.push(message)
    else inside.set(call.sessionId, [...(inside.get(call.sessionId) ?? []), message])
  }
  const items: Item[] = [
    ...messages.map((message) => ({ at: message.at, from: message.from, message })),
    ...outgoing.map((entry) => ({ at: entry.at, from: 'you' as const, outgoing: entry })),
    ...started.flatMap((call) => {
      const said = inside.get(call.sessionId) ?? []
      const head: Item = { at: call.at, from: 'seoha', call, count: said.length, seqs: said.map((m) => m.seq) }
      return [head, ...(opened.has(call.sessionId)
        ? said.map((message) => ({ at: message.at, from: message.from, message })) : [])]
    }),
  ]
  const visit = (item: Item | undefined) => !!item && 'message' in item && item.message.channel === 'visit'
  const joined = (a: Item | undefined, b: Item | undefined) => !!a && !!b && a.from === b.from
    && !('call' in a) && !('call' in b) && visit(a) === visit(b)
    && Math.abs(Date.parse(b.at) - Date.parse(a.at)) < GROUP_MS && day(a.at) === day(b.at)
  const sameVisit = (a: Item | undefined, b: Item | undefined) => visit(a) && visit(b)
    && Math.abs(Date.parse(b!.at) - Date.parse(a!.at)) < BUNDLE_MS && day(a!.at) === day(b!.at)
  const rows: Row[] = []
  items.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  let folded = false
  items.forEach((item, index) => {
    const before = items[index - 1]
    if (!before || day(before.at) !== day(item.at)) rows.push({ kind: 'date', key: `date:${day(item.at)}`, at: item.at })
    if (visit(item) && !sameVisit(before, item)) {
      const group = [(item as { message: ChatMessage }).message]
      for (let next = index + 1; sameVisit(items[next - 1], items[next]); next += 1) {
        group.push((items[next] as { message: ChatMessage }).message)
      }
      const key = `visit:${group[0]!.key}`
      folded = !opened.has(key)
      rows.push({ kind: 'bundle', key, at: item.at, place: group.find((m) => m.place)?.place,
        seqs: group.map((m) => m.seq), open: !folded })
    }
    if (visit(item) && folded) return
    const first = !joined(before, item)
    const last = !joined(item, items[index + 1])
    rows.push('message' in item
      ? { kind: 'message', key: item.message.key, message: item.message, first, last }
      : 'call' in item
        ? { kind: 'call', key: `call:${item.call.sessionId}`, call: item.call, count: item.count, seqs: item.seqs,
          open: opened.has(item.call.sessionId) }
        : { kind: 'outgoing', key: item.outgoing.id, outgoing: item.outgoing, first, last })
  })
  if (typing) rows.push({ kind: 'typing', key: 'typing', first: items.at(-1)?.from !== 'seoha' })
  return rows
}

/** 쓰는 중을 보이는 시간: 글자 수 × 120ms, 0.8~4초. */
export function typingDelay(text: string): number {
  return Math.min(4000, Math.max(800, [...text].length * 120))
}

/** 사용자 PC의 날짜. */
export function day(at: string): string {
  const date = new Date(at)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
