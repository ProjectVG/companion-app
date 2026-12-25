import { describe, expect, it } from 'vitest'
import { EventHub, type RoomSink } from '../../src/main/hub/events'
import { blankRoom } from '../../src/shared/rooms'
import type { EngineEvent } from '../../src/shared/engine-types'

const SECRET = '지울 말 표식'
const at = '2026-12-15T12:00:00Z'
const input = (seq: number, text: string): EngineEvent => ({ seq, type: 'input.accepted', at, text, message_id: `${seq}` })
const erased = (seq: number): EngineEvent => ({ seq, type: 'input.accepted', at, redacted: true, message_id: `${seq}` })
const marker = (seq: number, target_seq: number): EngineEvent => ({ seq, type: 'history.redacted', at, target_seq })

/** 방 하나의 상태. */
function sink(seenUntil = '') {
  const state = { conversation: blankRoom('liria').conversation, readAt: seenUntil }
  const value: RoomSink = {
    name: () => '리리아', conversation: () => state.conversation,
    setConversation: (change) => { state.conversation = { ...state.conversation, ...change } },
    setPresence: () => {}, setLast: () => {}, setSendFailed: () => {}, memoryReady: () => {},
    readAt: () => state.readAt, read: (at) => { state.readAt = at },
  }
  return { state, value }
}

/** 엔진의 history.page 응답만 흉내 내고, SSE로 받은 것은 accept로 넣는다. */
function setup(stored: EngineEvent[]) {
  const hub = new EventHub('liria', sink().value, { events: () => {}, delta: () => {} })
  hub['client'] = { conversation: async () => ({ type: 'history.page', events: stored, has_more: false }) } as never
  const page = async () => {
    const result = await hub.page(100)
    if (!result.ok) throw new Error('page failed')
    return JSON.stringify(result.data.events)
  }
  return { receive: (events: EngineEvent[]) => hub['accept'](events), page }
}

describe('지운 원문은 다시 보이지 않는다', () => {
  it('지움 표식이 최근 창 밖으로 밀려난 뒤에도', async () => {
    const { receive, page } = setup([erased(1)])
    receive([input(1, SECRET)])
    receive([marker(2, 1)])
    receive(Array.from({ length: 400 }, (_, index) => input(index + 3, '다른 말')))
    expect(await page()).not.toContain(SECRET)
  })

  it('표식이 왔고 원본이 창에 남아 있을 때', async () => {
    const { receive, page } = setup([])
    receive([input(1, SECRET)])
    receive([marker(2, 1)])
    expect(await page()).not.toContain(SECRET)
  })

  it('지운 직후, 표식이 아직 SSE로 오지 않았을 때', async () => {
    const { receive, page } = setup([erased(1)])
    receive([input(1, SECRET)])
    expect(await page()).not.toContain(SECRET)
  })
})

describe('안 읽음', () => {
  it('읽은 곳 뒤의 말만 센다. 따라잡기로 온 지난 말도 읽은 적이 없으면 센다', () => {
    const room = sink('2026-12-10T00:00:00Z')
    const hub = new EventHub('liria', room.value, { events: () => {}, delta: () => {}, watching: () => false })
    const said = (seq: number, when: string, backfilled?: boolean): EngineEvent =>
      ({ seq, type: 'proactive.sent', at: when, text: '말', backfilled })
    ;(hub as unknown as { accept(events: EngineEvent[]): void }).accept([
      said(1, '2026-12-09T00:00:00Z', true), said(2, '2026-12-11T00:00:00Z', true), said(3, '2026-12-11T00:00:00Z')])
    expect(room.state.conversation.unread).toBe(2)
  })
})
