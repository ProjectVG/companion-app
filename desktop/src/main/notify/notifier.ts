/**
 * 캐릭터의 말을 PC 알림으로 알린다(screens.md 9절, DESK-06·09, characters.md 7절).
 * - 그 방을 보고 있거나 알림을 끈 방이면 알리지 않는다.
 * - 방해 금지·잠금·전체 화면 동안에는 미뤘다가 풀리면 한 번 알린다.
 * - 방마다 이미 알린 시각(notifiedAt)을 저장해 다시 켜도 같은 말을 두 번 알리지 않는다.
 *   꺼져 있는 동안 온 말은 켤 때 한 번에 알린다.
 */
import type { EngineEvent } from '../../shared/engine-types'

export interface NotifierDeps {
  /** roomId가 null이면 여러 방의 말이다(누르면 채팅 목록). */
  show(title: string, body: string, roomId: string | null): void
  /** 그 방 캐릭터의 지금 이름. */
  name(roomId: string): string
  /** 여러 명이 말한 알림의 제목. */
  appName(): string
  /** 그 방을 보고 있는가. */
  watching(roomId: string): boolean
  muted(roomId: string): boolean
  /** 방해 금지, 잠금, 전체 화면. */
  blocked(): boolean
  /** 첫 실행을 마치기 전에는 알리지 않는다. */
  enabled(): boolean
  preview(): boolean
  lastNotified(roomId: string): string
  remember(roomId: string, at: string): void
  /** 잠깐 뒤에 부른다. 시험에서는 바꿔 끼운다. */
  later?(run: () => void, ms: number): void
}

/** 따라잡기로 말이 나뉘어 올 때 한 번에 알리려고 모으는 시간. */
export const GATHER_MS = 3000

export class Notifier {
  private held: { roomId: string; text: string }[] = []
  private gathering = false

  constructor(private readonly deps: NotifierDeps) {}

  accept(roomId: string, events: EngineEvent[]): void {
    const last = Date.parse(this.deps.lastNotified(roomId)) || 0
    let newest = last
    const texts: string[] = []
    let backfilled = false
    for (const event of events) {
      if ((event.type !== 'reply.completed' && event.type !== 'proactive.sent') || event.redacted) continue
      if (event.channel === 'call') continue // 통화에서 귀로 들은 말이다.
      if (event.channel === 'visit') continue // 함께 있는 동안의 말은 알리지 않는다.
      const at = Date.parse(event.at)
      if (at <= last) continue
      newest = Math.max(newest, at)
      backfilled ||= !!event.backfilled
      texts.push(...(event.messages?.map((message) => message.text) ?? [event.text ?? '']))
    }
    if (newest === last) return
    this.deps.remember(roomId, new Date(newest).toISOString())
    if (!this.deps.enabled() || this.deps.watching(roomId) || this.deps.muted(roomId)) return
    this.held.push(...texts.map((text) => ({ roomId, text })))
    if (backfilled && !this.gathering) {
      this.gathering = true
      const later = this.deps.later ?? ((run: () => void, ms: number) => void setTimeout(run, ms))
      later(() => { this.gathering = false; this.flush() }, GATHER_MS)
    }
    this.flush()
  }

  /** 막는 상태가 풀렸을 때도 부른다. */
  flush(): void {
    if (!this.held.length || this.gathering || this.deps.blocked()) return
    const held = this.held
    this.held = []
    const rooms = [...new Set(held.map((item) => item.roomId))]
    const first = rooms[0]!
    const name = this.deps.name(first)
    if (rooms.length > 1) {
      this.deps.show(this.deps.appName(), `${name} 외 ${rooms.length - 1}명에게서 메시지 ${held.length}개`, null)
    } else if (held.length > 1) {
      this.deps.show(name, `${name}에게서 메시지 ${held.length}개`, first)
    } else {
      this.deps.show(name, this.deps.preview() ? held[0]!.text : '새 메시지', first)
    }
  }

  /** 대화를 봤거나 방이 없어졌으면 미뤄 둔 알림은 필요 없다. 방을 안 주면 모두 버린다. */
  seen(roomId?: string): void {
    this.held = roomId ? this.held.filter((item) => item.roomId !== roomId) : []
  }
}
