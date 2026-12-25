/** 실제 엔진(echo 응답기)을 관리 실행으로 띄워 main의 연결 계층과 왕복을 확인한다. 모델 호출 없음. */
import { readFeatures } from '../../src/shared/features'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { EngineClient } from '../../src/main/clients/engine'
import type { EventHub } from '../../src/main/hub/events'
import { Rooms } from '../../src/main/rooms/rooms'
import { SettingsStore } from '../../src/main/settings/app-settings'
import { PRIMARY_CHARACTER, PRIMARY_ROOM, primaryRoom } from '../../src/shared/rooms'
import { Store } from '../../src/main/state/store'
import { engineLaunch } from '../../src/main/supervisor/engine'
import { loadScenes } from '../../src/main/pack/scenes'
import { Visit } from '../../src/main/visit/visit'
import { ProcessSupervisor } from '../../src/main/supervisor/process'
import type { EngineEvent } from '../../src/shared/engine-types'
import type { PlacesState, VisitResults } from '../../src/shared/visit'

const source = fileURLToPath(new URL('../../../engine/src', import.meta.url))
const python = process.env.COMPANION_PYTHON || 'python'
const pack = fileURLToPath(new URL('../../../engine/tests/fixtures/pack', import.meta.url))
const wait = { timeout: 20_000, interval: 50 }

/** main이 하듯 방 명단을 만들고 첫 캐릭터의 연결을 준다. */
function connect(supervisor: ProcessSupervisor, dir: string, received: EngineEvent[]) {
  const store = new Store(() => {})
  const others: [string, EngineEvent][] = []
  const rooms = new Rooms(supervisor, store, new SettingsStore(join(dir, 'app-settings.json')), {
    events: (roomId, events) => {
      if (roomId === PRIMARY_ROOM) received.push(...events)
      else others.push(...events.map((event): [string, EngineEvent] => [roomId, event]))
    },
    delta: () => {},
    watching: () => true,
  }, undefined, { backoffMs: [50] })
  return { store, rooms, others, hub: rooms.hub(PRIMARY_ROOM) as EventHub, room: () => primaryRoom(store.current).conversation }
}

describe('엔진 관리 실행과 SSE', () => {
  const dir = mkdtempSync(join(tmpdir(), 'contract-'))
  const received: EngineEvent[] = []
  const supervisor = new ProcessSupervisor({
    launch: () => engineLaunch({ python, source, dataDir: dir }, { kind: 'echo' }, '0.0.0-test', pack, readFeatures('all')),
    restartDelaysMs: [50],
  })
  const { store, rooms, others, hub, room } = connect(supervisor, dir, received)
  const client = () => new EngineClient(supervisor.status.endpoint!, PRIMARY_CHARACTER)
  const types = () => received.map((event) => event.type)
  /** main이 SSE로 받아 쥐고 있는 최근 이벤트. */
  const recent = () => (hub as unknown as { recent: EngineEvent[] }).recent

  beforeAll(async () => {
    supervisor.start()
    await vi.waitFor(() => expect(room().connected).toBe(true), wait)
  })

  afterAll(async () => {
    rooms.close()
    await supervisor.stop()
    rmSync(dir, { recursive: true, force: true })
  })

  it('보낸 말의 답이 SSE로 온다', async () => {
    // 사람 속도를 끄고 왕복만 본다.
    await client().control({ type: 'settings.update', changes: { world: { reply_pace: 'fast' } } })
    const result = await hub.send('계약 시험', randomUUID())
    expect(result.ok).toBe(true)
    await vi.waitFor(() => expect(types()).toContain('reply.completed'), wait)
    // 관리 실행은 대화가 없으면 서하의 첫 인사를 먼저 남긴다.
    expect(types().filter((type) => !type.startsWith('life.')).slice(0, 2)).toEqual(['proactive.sent', 'input.accepted'])
    expect(room().lastSeq).toBe(received.at(-1)!.seq)
    expect(room().sessionEpoch).toMatch(/^[0-9a-f]{32}$/)
    const page = await hub.page(10)
    expect(page.ok && page.data.events.map((event) => event.seq)).toEqual(received.map((event) => event.seq))
    const found = await hub.search('계약')
    expect(found.ok && found.data.length).toBeGreaterThan(0)
  })

  it('모두 지우기 뒤에도 reset하고 새 epoch의 리리아와 대화한다', async () => {
    const before = room().sessionEpoch
    expect((await rooms.wipeAll()).ok).toBe(true)
    await vi.waitFor(() => {
      // 새로 만든 리리아는 첫 인사 뒤에 오늘 일과도 남긴다. 지난 대화는 없다.
      expect(recent().filter((event) => !event.type.startsWith('life.')).map((event) => [event.seq, event.type]))
        .toEqual([[1, 'proactive.sent']])
      expect(room().sessionEpoch).not.toBe(before)
      expect(room().connected).toBe(true)
    }, wait)
    expect((await hub.send('다시 안녕', 'after-wipe')).ok).toBe(true)
  })

  it('wipe 뒤에는 reset하고 새 epoch를 쓴다', async () => {
    const before = room().sessionEpoch
    await client().control({ type: 'data.wipe', confirm: 'DELETE_ALL' })
    await vi.waitFor(() => {
      // 지난 대화는 없고 첫 인사만 새로 남는다.
      expect(recent().map((event) => [event.seq, event.type])).toEqual([[1, 'proactive.sent']])
      expect(room().lastSeq).toBe(1)
      expect(room().sessionEpoch).not.toBe(before)
      expect(room().connected).toBe(true)
    }, wait)
  })

  it('엔진이 죽으면 다시 띄우고 epoch가 달라 처음부터 다시 읽는다', async () => {
    received.length = 0
    // 먼저 연락을 꺼 둔다. 오후에 돌리면 재시작 직후 하루의 가벼운 말이 끼어든다(실제 시계를 쓴다).
    await client().control({ type: 'settings.update', changes: { world: { reply_pace: 'fast' }, proactive: { enabled: false } } })
    await hub.send('재시작 전', randomUUID())
    await vi.waitFor(() => expect(types()).toContain('reply.completed'), wait)
    const before = room().sessionEpoch
    const count = received.length
    const total = recent().length
    process.kill(supervisor.pid!)
    await vi.waitFor(() => {
      expect(room().sessionEpoch).not.toBe(before)
      expect(room().connected).toBe(true)
      expect(recent()).toHaveLength(total)
    }, wait)
    expect(received.length).toBe(count + total)
  })

  it('팩의 첫 글에 좋아요와 댓글을 달면 서하의 답 댓글이 이벤트로 온다', async () => {
    await client().control({ type: 'settings.update', changes: { world: { reply_pace: 'fast' } } })
    const list = await client().control({ type: 'sns.list', account: 'shop', limit: 30 })
    const posts = list.posts as { id: string; photo_ids: string[] }[]
    expect(posts.map((post) => post.id)).toEqual(['seed-shelf', 'seed-dust', 'seed-intro'])
    expect((await client().control({ type: 'sns.like', post_id: 'seed-dust', liked: true })).liked_by_user).toBe(true)
    expect((await client().control({ type: 'sns.comment', post_id: 'seed-dust', text: '먼지 귀엽다' })).type).toBe('sns.comment')
    await vi.waitFor(() => expect(received.filter((event) => event.type === 'sns.commented')).toHaveLength(2), wait)
  })

  it('같이 있기: 초대를 열고 오버레이에서 말하면 바로 답이 온다', async () => {
    const started = await hub.control({ type: 'session.start', kind: 'invite' }, 'session.started')
    if (!started.ok) throw new Error(started.error.detail)
    const session_id = started.data.session_id as string
    await vi.waitFor(() => expect(types()).toContain('invite.started'), wait)
    expect((await client().control({ type: 'presence.get' })).presence).toMatchObject({ in_session: 'invite' })
    const before = received.length
    expect((await hub.send('옆에 있어?', randomUUID(), 'overlay', { activity: 'focus' })).ok).toBe(true)
    await vi.waitFor(() => expect(received.slice(before).map((event) => event.type)).toContain('reply.completed'), wait)
    expect((await hub.control({ type: 'session.end', session_id }, 'session.ack')).ok).toBe(true)
  })

  it('친구를 더해 두 방에서 따로 대화하고, 기억을 적고, 지운다', async () => {
    const templates = await rooms.templates()
    expect(templates.ok && templates.data.map((entry) => [entry.id, entry.added]))
      .toEqual(expect.arrayContaining([['liria', true], ['jiwoo', false]]))
    const added = await rooms.add('jiwoo')
    expect(added.ok && added.data.roomId).toBe('c:jiwoo')
    const jiwoo = () => store.current.rooms['c:jiwoo']!
    const theirs = () => others.filter(([roomId]) => roomId === 'c:jiwoo').map(([, event]) => event)
    await vi.waitFor(() => expect(theirs().map((event) => event.type)).toContain('proactive.sent'), wait) // 첫 인사
    expect(jiwoo().lines.call_answer).toBeTruthy()
    const other = rooms.hub('c:jiwoo')!
    await other.control({ type: 'settings.update', changes: { world: { reply_pace: 'fast' } } }, 'settings.state')
    received.length = 0
    expect((await other.send('지우에게만 하는 말', randomUUID())).ok).toBe(true)
    await vi.waitFor(() => expect(theirs().map((event) => event.type)).toContain('reply.completed'), wait)
    expect(received.map((event) => event.text ?? '').join()).not.toContain('지우에게만')
    expect(jiwoo().last?.text).toBeTruthy()

    const written = await other.control({ type: 'memory.add', text: '고수를 못 먹는다', kind: 'preference' }, 'memory.updated')
    expect(written.ok).toBe(true)
    const mine = await hub.control({ type: 'memory.list' }, 'memory.list')
    expect(JSON.stringify(mine)).not.toContain('고수')
    const counts = await rooms.counts('c:jiwoo')
    expect(counts.ok && counts.data.memories).toBeGreaterThan(0)

    expect((await rooms.remove('c:jiwoo')).ok).toBe(true)
    expect(Object.keys(store.current.rooms)).toEqual([PRIMARY_ROOM])
  })
})

describe('놀러 가기 왕복(L9)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'contract-visit-'))
  const pack = fileURLToPath(new URL('../fixtures/scene-pack', import.meta.url))
  const received: EngineEvent[] = []
  const supervisor = new ProcessSupervisor({
    launch: () => engineLaunch({ python, source, dataDir: dir }, { kind: 'echo' }, '0.0.0-test', pack, readFeatures('all')),
  })
  const { rooms, room } = connect(supervisor, dir, received)
  const visit = new Visit(rooms.primary, () => loadScenes(pack))

  beforeAll(async () => {
    supervisor.start()
    await vi.waitFor(() => expect(room().connected).toBe(true), wait)
  })

  afterAll(async () => {
    rooms.close()
    await supervisor.stop()
    rmSync(dir, { recursive: true, force: true })
  })

  it('들어가서 인사를 받고, 물건을 누르고, 말을 걸고, 나온다', async () => {
    const places = await visit.handle({ op: 'places' })
    if (!places.ok) throw new Error(places.error.detail)
    const shop = (places.data as PlacesState).places.find((item) => item.place === 'shop')!
    // 실제 시계를 쓰므로 가게가 닫힌 시각이면 닫힘만 확인한다(열림 규칙의 시험은 엔진의 가짜 시계가 맡는다).
    const entered = await visit.handle({ op: 'enter', place: 'shop' })
    if (!shop.open) {
      expect(!entered.ok && entered.error.userMessage).toBe('가게는 문을 닫았어요.')
      return
    }
    if (!entered.ok) throw new Error(entered.error.detail)
    const { sessionId } = entered.data as VisitResults['enter']
    const lines = () => received.filter((event) => event.type === 'proactive.sent' && event.channel === 'visit')
    await vi.waitFor(() => expect(lines()).toHaveLength(1), wait)
    const acted = await visit.handle({ op: 'act', sessionId, object: 'dust', verb: 'pet' })
    expect(acted.ok && acted.data).toEqual({ reacts: true })
    await vi.waitFor(() => expect(lines()).toHaveLength(2), wait)
    await visit.handle({ op: 'say', place: 'shop', text: '먼지 귀엽다', messageId: randomUUID() })
    await vi.waitFor(() => expect(received.some((e) => e.type === 'reply.completed' && e.channel === 'visit')).toBe(true), wait)
    const left = await visit.handle({ op: 'leave', sessionId })
    expect(left.ok && left.data).toEqual({ farewell: '또 와' })
    await vi.waitFor(() => expect(received.map((e) => e.type)).toContain('visit.ended'), wait)
  })
})
