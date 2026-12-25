/** 여러 방(characters.md 7절, 7.1절 상태 × 사건). 엔진의 명단 응답과 SSE만 흉내 낸다. */
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { chatRooms, keepOrder } from '../../src/renderer/app/rooms/order'
import { drawers, isWritten } from '../../src/renderer/app/rooms/drawers'
import type { EventHub } from '../../src/main/hub/events'
import { requests } from '../../src/main/ipc/contract'
import { Rooms } from '../../src/main/rooms/rooms'
import { SettingsStore } from '../../src/main/settings/app-settings'
import { Store } from '../../src/main/state/store'
import type { ProcessSupervisor } from '../../src/main/supervisor/process'
import { inCall, IDLE_CALL } from '../../src/shared/call'
import type { EngineEvent } from '../../src/shared/engine-types'
import { CHANNEL, type Memory } from '../../src/shared/ipc'

const LIRIA = 'c:liria'
const JIWOO = 'c:jiwoo'
const item = (id: string, name: string, ok = true) => ({ id, ok, name, intro: `${name} 소개`, last: null, lines: {} })
const at = (minute: number) => `2026-12-25T12:${String(minute).padStart(2, '0')}:00.000Z`
const said = (seq: number, minute: number, text = '뭐 해?'): EngineEvent =>
  ({ seq, type: 'reply.completed', at: at(minute), text })
const started = (seq: number): EngineEvent => ({ seq, type: 'turn.started', at: at(0) })

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'rooms-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

async function setup(listed = [item('liria', '리리아'), item('jiwoo', '지우')], saved?: object) {
  const path = join(dir, 'app-settings.json')
  if (saved) writeFileSync(path, JSON.stringify(saved))
  const settings = new SettingsStore(path, () => new Date(at(0)))
  const store = new Store(() => {})
  const seen: [string, EngineEvent[]][] = []
  const view = { room: '' }
  const roster = { list: listed, requests: [] as Record<string, unknown>[] }
  const rooms = new Rooms(new EventEmitter() as unknown as ProcessSupervisor, store, settings, {
    events: (roomId, events) => seen.push([roomId, events]),
    delta: () => {},
    watching: (roomId) => view.room === roomId,
  })
  rooms['roster'] = { roster: async (request: Record<string, unknown>) => {
    roster.requests.push(request)
    if (request.type === 'roster.remove') {
      roster.list = roster.list.filter((entry) => entry.id !== request.id)
      return { type: 'roster.removed', id: request.id }
    }
    return { type: 'roster.list', characters: roster.list }
  } } as never
  await rooms.sync()
  const receive = (roomId: string, events: EngineEvent[]) =>
    (rooms.hub(roomId) as unknown as { accept(events: EngineEvent[]): void }).accept(events)
  const room = (roomId: string) => store.current.rooms[roomId]!
  return { rooms, store, settings, seen, view, roster, receive, room }
}

describe('방 하나이던 때의 값', () => {
  const old = { version: 1, onboarded: true, draft: '쓰던 말', notifiedAt: at(5), characterName: '유나' }

  it('쓰던 글, 읽은 곳, 이름이 리리아의 방에 남는다', async () => {
    const { settings, room, receive } = await setup([item('liria', '유나')], old)
    expect(settings.current.rooms[LIRIA]).toMatchObject({ draft: '쓰던 말', notifiedAt: at(5), readAt: at(5) })
    expect(settings.current).toMatchObject({ draft: '', notifiedAt: '' })
    expect(room(LIRIA).name).toBe('유나')
    receive(LIRIA, [said(1, 4), said(2, 6)])
    expect(room(LIRIA).conversation.unread).toBe(1) // 읽은 곳 뒤의 것만
  })

  it('알린 적이 없으면 지난 말은 읽은 것으로 본다', async () => {
    const { room, receive } = await setup([item('liria', '리리아')], { version: 1, onboarded: true })
    receive(LIRIA, [{ ...said(1, 0), at: '2026-12-01T00:00:00.000Z' }])
    expect(room(LIRIA).conversation.unread).toBe(0)
  })
})

describe('두 방', () => {
  it('답, 입력 중, 안 읽은 수, 마지막 말이 섞이지 않는다', async () => {
    const { rooms, seen, receive, room } = await setup()
    receive(LIRIA, [started(1)])
    receive(JIWOO, [started(1)])
    expect([room(LIRIA).conversation.typing, room(JIWOO).conversation.typing]).toEqual([true, true])
    receive(JIWOO, [said(2, 1, '지우의 말')])
    expect(room(JIWOO)).toMatchObject({ conversation: { typing: false, unread: 1 }, last: { text: '지우의 말' } })
    expect(room(LIRIA)).toMatchObject({ conversation: { typing: true, unread: 0 }, last: null })
    expect(rooms.typing).toBe(true) // 모두 끝난 뒤에 엔진을 다시 띄운다
    receive(LIRIA, [said(2, 2)])
    expect(rooms.typing).toBe(false)
    expect(rooms.unread).toBe(2)
    expect(seen.map(([roomId]) => roomId)).toEqual([LIRIA, JIWOO, JIWOO, LIRIA])
  })

  it('보고 있는 방의 새 말은 읽음, 창이 뒤에 있으면 안 읽음이고 보면 지워진다', async () => {
    const { rooms, view, settings, receive, room } = await setup()
    view.room = JIWOO
    receive(JIWOO, [said(1, 1)])
    expect(room(JIWOO).conversation.unread).toBe(0)
    expect(settings.current.rooms[JIWOO]!.readAt).toBe(at(1))
    view.room = ''
    receive(JIWOO, [said(2, 2)])
    expect(room(JIWOO).conversation.unread).toBe(1)
    rooms.seen(JIWOO)
    expect(room(JIWOO).conversation.unread).toBe(0)
    expect(settings.current.rooms[JIWOO]!.readAt).toBe(at(2))
  })

  it('쓰던 글은 방마다 남고, 방 번호가 없는 요청은 받지 않는다', async () => {
    const { settings } = await setup()
    settings.room(LIRIA, { draft: '리리아에게' })
    settings.room(JIWOO, { draft: '지우에게' })
    expect(new SettingsStore(join(dir, 'app-settings.json')).current.rooms).toMatchObject(
      { [LIRIA]: { draft: '리리아에게' }, [JIWOO]: { draft: '지우에게' } })
    const { args } = requests[CHANNEL.convDraft]
    expect(args.safeParse({ text: 'x' }).success).toBe(false)
    expect(args.safeParse({ roomId: '../x', text: 'x' }).success).toBe(false)
    expect(args.safeParse({ roomId: JIWOO, text: 'x' }).success).toBe(true)
  })

  it('지운 원문의 마지막 말은 남은 말로 바뀐다', async () => {
    const { receive, room } = await setup()
    receive(JIWOO, [said(1, 1, '먼저'), said(2, 2, '지울 말')])
    receive(JIWOO, [{ seq: 3, type: 'history.redacted', at: at(3), target_seq: 2 }])
    expect(room(JIWOO).last?.text).toBe('먼저')
  })
})

describe('친구 삭제와 깨진 데이터', () => {
  it('답하는 중에 지우면 늦게 온 답은 버린다', async () => {
    const { rooms, store, seen, settings, receive } = await setup()
    receive(JIWOO, [started(1)])
    const late = rooms.hub(JIWOO) as EventHub
    expect((await rooms.remove(JIWOO)).ok).toBe(true)
    ;(late as unknown as { accept(events: EngineEvent[]): void }).accept([said(2, 1)])
    expect(store.current.rooms[JIWOO]).toBeUndefined()
    expect(settings.current.rooms[JIWOO]).toBeUndefined()
    expect(rooms.hub(JIWOO)).toBeUndefined()
    expect(seen.filter(([, events]) => events.some((event) => event.type === 'reply.completed'))).toEqual([])
    expect(rooms.typing).toBe(false)
  })

  it('마지막 친구를 지우면 방이 없다', async () => {
    const { rooms, store } = await setup([item('liria', '리리아')])
    await rooms.remove(LIRIA)
    expect(store.current.rooms).toEqual({})
    expect(store.current.activeRoom).toBe('')
  })

  it('한 명의 데이터가 깨지면 그 방만 연결하지 않는다', async () => {
    const { rooms, room, receive } = await setup([item('liria', '리리아'), item('jiwoo', '지우', false)])
    expect(room(JIWOO).ok).toBe(false)
    expect(rooms['hubs'].has(JIWOO)).toBe(false)
    receive(LIRIA, [said(1, 1)])
    expect(room(LIRIA).ok).toBe(true)
  })

  it('통화 중인 친구만 막는다(벨이 울리는 중 포함)', () => {
    expect(inCall({ ...IDLE_CALL, phase: 'ringing', roomId: JIWOO }, JIWOO)).toBe(true)
    expect(inCall({ ...IDLE_CALL, phase: 'active', roomId: JIWOO }, LIRIA)).toBe(false)
    expect(inCall(IDLE_CALL, JIWOO)).toBe(false)
  })
})

describe('채팅 목록', () => {
  it('말이 있던 방만, 고정 먼저 그다음 최근 순. 마우스가 올라 있으면 차례를 지킨다', async () => {
    const { rooms, store, receive } = await setup()
    expect(chatRooms(store.current.rooms)).toEqual([])
    receive(LIRIA, [said(1, 1)])
    receive(JIWOO, [said(1, 2)])
    const shown = chatRooms(store.current.rooms).map((room) => room.id)
    expect(shown).toEqual([JIWOO, LIRIA])
    receive(LIRIA, [said(2, 3)])
    expect(chatRooms(store.current.rooms).map((room) => room.id)).toEqual([LIRIA, JIWOO])
    expect(keepOrder(shown, chatRooms(store.current.rooms)).map((room) => room.id)).toEqual([JIWOO, LIRIA])
    rooms.setPrefs(JIWOO, { pinned: true })
    expect(chatRooms(store.current.rooms).map((room) => room.id)).toEqual([JIWOO, LIRIA])
  })
})

describe('기억 서랍', () => {
  const memory = (fields: Partial<Memory>): Memory => ({ id: 'm', text: '말', kind: 'fact', status: 'active',
    source_seqs: [1], evidence: 'user_message', ...fields }) as Memory

  it('저장된 종류를 칸으로 묶고 모르는 종류는 있었던 일이다', () => {
    const boxes = drawers([memory({}), memory({ kind: 'promise' }), memory({ kind: '새종류' }),
      memory({ evidence: 'char_self' }), memory({ status: 'archived' })], '지우')
    expect(boxes.map((box) => [box.label, box.memories.length])).toEqual(
      [['나에 대해', 1], ['우리 사이', 1], ['있었던 일', 1], ['지우의 이야기', 1], ['보관함', 1]])
  })

  it('검색 모델이 없을 때의 저장소는 직접 적은 종류(category)를 따른다', () => {
    const boxes = drawers([memory({ kind: 'stated' }), memory({ kind: 'stated', category: 'promise' })], '지우')
    expect(boxes.map((box) => box.memories.length)).toEqual([1, 1, 0, 0, 0])
  })

  it('직접 적은 것은 근거 말이 없다', () => {
    expect(isWritten(memory({ evidence: 'user_edit', source_seqs: [] }))).toBe(true)
    expect(isWritten(memory({ evidence: 'user_edit' }))).toBe(false) // 고친 기억
  })
})
