/**
 * 서하의 말을 PC 알림으로 알린다(screens.md 9절, DESK-06·09).
 * - 대화 창을 보고 있으면 알리지 않는다.
 * - 방해 금지·잠금·전체 화면 동안에는 미뤘다가 풀리면 한 번 알린다.
 * - 이미 알린 시각(notifiedAt)을 저장해 다시 켜도 같은 말을 두 번 알리지 않는다.
 *   꺼져 있는 동안 온 말은 켤 때 한 번에 알린다.
 */
import type { EngineEvent } from '../../shared/engine-types'

export interface NotifierDeps {
  show(title: string, body: string): void
  /** 대화 창을 보고 있는가. */
  watching(): boolean
  /** 방해 금지, 잠금, 전체 화면. */
  blocked(): boolean
  /** 첫 실행을 마치기 전에는 알리지 않는다. */
  enabled(): boolean
  preview(): boolean
  lastNotified(): string
  remember(at: string): void
}

export class Notifier {
  private held: string[] = []

  constructor(private readonly deps: NotifierDeps) {}

  accept(events: EngineEvent[]): void {
    const last = Date.parse(this.deps.lastNotified()) || 0
    let newest = last
    const texts: string[] = []
    for (const event of events) {
      if ((event.type !== 'reply.completed' && event.type !== 'proactive.sent') || event.redacted) continue
      if (event.channel === 'visit') continue // 함께 있는 동안의 말은 알리지 않는다.
      const at = Date.parse(event.at)
      if (at <= last) continue
      newest = Math.max(newest, at)
      texts.push(...(event.messages?.map((message) => message.text) ?? [event.text ?? '']))
    }
    if (newest === last) return
    this.deps.remember(new Date(newest).toISOString())
    if (!this.deps.enabled() || this.deps.watching()) return
    this.held.push(...texts)
    this.flush()
  }

  /** 막는 상태가 풀렸을 때도 부른다. */
  flush(): void {
    if (!this.held.length || this.deps.blocked()) return
    const texts = this.held
    this.held = []
    if (texts.length > 1) this.deps.show('서하', `서하에게서 메시지 ${texts.length}개`)
    else this.deps.show('서하', this.deps.preview() ? texts[0]! : '새 메시지')
  }

  /** 대화를 봤으면 미뤄 둔 알림은 필요 없다. */
  seen(): void {
    this.held = []
  }
}
