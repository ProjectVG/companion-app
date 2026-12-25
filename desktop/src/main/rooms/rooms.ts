/**
 * 채팅방 명단(characters.md 7절): 캐릭터마다 EventHub 하나, 방마다 상태 하나.
 * 명단의 원본은 엔진(roster.list)이고, 방의 설정(쓰던 글, 읽은 곳, 고정, 알림 끄기)은 앱 설정에 둔다.
 * electron에 기대지 않아 시험에서 그대로 쓴다.
 */
import type { EngineDelta, EngineEvent, Presence } from '../../shared/engine-types'
import type { AppError, Result } from '../../shared/ipc'
import { readLines, type CharacterLines } from '../../shared/lines'
import {
  blankRoom, characterOf, IDLE_CONVERSATION, PRIMARY_CHARACTER, PRIMARY_ROOM, roomOf, type Room, type Template,
} from '../../shared/rooms'
import { EngineClient } from '../clients/engine'
import type { SseOptions } from '../clients/sse'
import type { Subject } from '../portrait/openai'
import type { Portraits } from '../portrait/portraits'
import { EventHub, IDLE_AVAILABILITY, type Availability, type RoomSink } from '../hub/events'
import type { SettingsStore } from '../settings/app-settings'
import type { Store } from '../state/store'
import type { ProcessSupervisor, Status } from '../supervisor/process'

export interface RoomsOutbox {
  events(roomId: string, events: EngineEvent[]): void
  delta(roomId: string, delta: EngineDelta): void
  /** 사용자가 이 방을 보고 있는가. */
  watching(roomId: string): boolean
  /** 명단이 달라졌다(추가·삭제·이름). */
  changed?(): void
}

interface RosterItem {
  id: string
  ok: boolean
  name: string | null
  intro: string
  last: Room['last']
  lines?: unknown
}

export class Rooms {
  private readonly hubs = new Map<string, EventHub>()
  private status: Status = { phase: 'stopped', endpoint: null }
  private roster: EngineClient | null = null
  private availability: Availability = IDLE_AVAILABILITY

  constructor(
    supervisor: ProcessSupervisor,
    private readonly store: Store,
    private readonly settings: SettingsStore,
    private readonly outbox: RoomsOutbox,
    /** 명단을 읽기 전에 쓰는 대사(설치본의 캐릭터 파일). */
    private readonly fallback: (characterId: string) => CharacterLines = () => readLines(null),
    private readonly options: SseOptions = {},
    /** 방마다 보일 얼굴. */
    private readonly face: (characterId: string, outfit: string | null) => ReturnType<Portraits['view']> | null = () => null,
  ) {
    const saved = settings.current.rooms
    const ids = Object.keys(saved).length ? Object.keys(saved) : [PRIMARY_ROOM]
    const rooms: Record<string, Room> = {}
    for (const id of ids) {
      const characterId = characterOf(id)
      const prefs = saved[id]
      rooms[id] = { ...blankRoom(characterId, prefs?.name || (characterId === PRIMARY_CHARACTER ? settings.current.characterName : '')),
        intro: prefs?.intro ?? '', lines: fallback(characterId), pinned: !!prefs?.pinned, muted: !!prefs?.muted }
    }
    for (const id of ids) rooms[id] = this.dress(rooms[id]!)
    store.replace('rooms', rooms)
    store.replace('activeRoom', rooms[settings.current.activeRoom] ? settings.current.activeRoom : ids[0] ?? '')
    for (const id of ids) this.hub(id)
    supervisor.on('status', (status) => this.follow(status))
  }

  has(roomId: string): boolean {
    return !!this.store.current.rooms[roomId]
  }

  room(roomId: string): Room | undefined {
    return this.store.current.rooms[roomId]
  }

  get typing(): boolean {
    return Object.values(this.store.current.rooms).some((room) => room.conversation.typing)
  }

  get unread(): number {
    return Object.values(this.store.current.rooms).reduce((sum, room) => sum + room.conversation.unread, 0)
  }

  /** 명단에 있는 방의 연결. 처음 부르면 만든다. */
  hub(roomId: string): EventHub | undefined {
    let hub = this.hubs.get(roomId)
    if (hub || !this.has(roomId)) return hub
    const holder: { hub?: EventHub } = {}
    /** 지운 방의 늦은 답은 버린다. */
    const live = () => this.hubs.get(roomId) === holder.hub
    hub = holder.hub = new EventHub(characterOf(roomId), this.sink(roomId, live), {
      events: (events) => { if (live()) this.outbox.events(roomId, events) },
      delta: (delta) => { if (live()) this.outbox.delta(roomId, delta) },
      watching: () => this.outbox.watching(roomId),
    }, this.options)
    this.hubs.set(roomId, hub)
    hub.setAvailability(this.availability)
    if (this.room(roomId)!.ok) hub.follow(this.status)
    return hub
  }

  /** 첫 캐릭터의 연결. 감춰 둔 기능이 쓰고, 지웠으면 늘 "준비 중"이다. */
  readonly primary = {
    control: (request: Record<string, unknown>, expected: string) =>
      this.hub(PRIMARY_ROOM)?.control(request, expected) ?? missing(),
    sendInVisit: (text: string, messageId: string, place: string) =>
      this.hub(PRIMARY_ROOM)?.sendInVisit(text, messageId, place) ?? missing(),
    send: (...args: Parameters<EventHub['send']>) => this.hub(PRIMARY_ROOM)?.send(...args) ?? missing(),
    remove: (seq: number) => this.hub(PRIMARY_ROOM)?.remove(seq) ?? missing(),
    metrics: () => this.hub(PRIMARY_ROOM)?.metrics() ?? Promise.resolve(null),
  }

  /** 마지막에 보던 방으로 기억한다. */
  open(roomId: string): void {
    if (!this.has(roomId)) return
    this.store.replace('activeRoom', roomId)
    if (this.settings.current.activeRoom !== roomId) this.settings.update({ activeRoom: roomId })
  }

  seen(roomId: string): void {
    this.hubs.get(roomId)?.seen()
  }

  setPrefs(roomId: string, change: { pinned?: boolean; muted?: boolean }): void {
    if (!this.has(roomId)) return
    this.settings.room(roomId, change)
    this.patch(roomId, change)
  }

  setAvailability(change: Partial<Availability>): void {
    this.availability = { ...this.availability, ...change }
    for (const hub of this.hubs.values()) hub.setAvailability(change)
  }

  async networkRestored(): Promise<void> {
    await Promise.all([...this.hubs.values()].map((hub) => hub.networkRestored()))
  }

  close(): void {
    for (const hub of this.hubs.values()) hub.close()
  }

  private follow(status: Status): void {
    this.status = status
    this.store.update('engine', { phase: status.phase, detail: status.detail,
      ...(status.phase === 'ready' ? {} : { memoryReady: false }) })
    this.roster = status.endpoint ? new EngineClient(status.endpoint, PRIMARY_CHARACTER) : null
    for (const [id, hub] of this.hubs) if (this.room(id)?.ok || !status.endpoint) hub.follow(status)
    if (status.phase === 'ready') void this.sync()
  }

  /** 명단을 엔진에서 다시 읽어 방과 연결을 맞춘다. */
  async sync(): Promise<boolean> {
    const result = await this.ask({ type: 'roster.list' }, 'roster.list')
    if (!result.ok) return false
    const listed = result.data.characters as RosterItem[]
    const before = this.store.current.rooms
    const next: Record<string, Room> = {}
    for (const item of listed) {
      const id = roomOf(item.id)
      const known = before[id] ?? blankRoom(item.id)
      const prefs = this.settings.current.rooms[id]
      const name = item.name ?? known.name
      next[id] = { ...known, ok: item.ok, name, intro: item.intro || known.intro,
        lines: item.lines ? readLines(item.lines) : before[id]?.lines ?? this.fallback(item.id),
        // 연결이 받은 마지막 말이 있으면 그쪽이 더 새롭다.
        last: newer(known.last, item.last), pinned: !!prefs?.pinned, muted: !!prefs?.muted }
      // 열 수 없는 방은 연결을 끊는다. 끊긴 연결의 늦은 값은 버려지므로 상태는 여기서 되돌린다.
      if (!item.ok) Object.assign(next[id], { conversation: IDLE_CONVERSATION, presence: null })
      next[id] = this.dress(next[id]!)
      // 이름을 사본으로 두어 엔진이 뜨기 전에도 목록을 보인다.
      if (prefs?.name !== name || prefs?.intro !== next[id].intro) this.settings.room(id, { name, intro: next[id].intro })
    }
    for (const id of Object.keys(before)) {
      if (next[id]) continue
      this.drop(id)
      this.settings.forgetRoom(id)
    }
    this.store.replace('rooms', next)
    if (!next[this.store.current.activeRoom]) this.store.replace('activeRoom', Object.keys(next)[0] ?? '')
    for (const id of Object.keys(next)) {
      if (next[id]!.ok) this.hub(id)
      else this.drop(id)
    }
    this.outbox.changed?.()
    return true
  }

  /** 얼굴이나 생성 상태가 바뀌었다. 안 주면 모든 방(팩을 바꿨을 때). */
  redress(characterId?: string): void {
    for (const id of characterId === undefined ? Object.keys(this.store.current.rooms) : [roomOf(characterId)]) this.patch(id, {})
  }

  /** 그림에 쓸 캐릭터 설정. 아직 읽을 수 없으면 null. */
  async portraitSubject(characterId: string): Promise<Subject | 'gone' | null> {
    if (!this.has(roomOf(characterId))) return this.roster ? 'gone' : null
    const result = await this.ask({ type: 'roster.portrait', id: characterId }, 'roster.portrait')
    return result.ok ? result.data.subject as Subject : null
  }

  private dress(room: Room): Room {
    return { ...room, ...this.face(room.characterId, room.presence?.outfit ?? null) }
  }

  async templates(): Promise<Result<Template[]>> {
    const result = await this.ask({ type: 'roster.templates' }, 'roster.templates')
    return result.ok ? { ok: true, data: result.data.templates as Template[] } : result
  }

  async add(template: string): Promise<Result<{ roomId: string }>> {
    const result = await this.ask({ type: 'roster.add', template }, 'roster.added')
    if (!result.ok) return result
    await this.sync()
    return { ok: true, data: { roomId: roomOf(result.data.id as string) } }
  }

  async counts(roomId: string): Promise<Result<{ messages: number; memories: number }>> {
    const result = await this.ask({ type: 'roster.get', id: characterOf(roomId) }, 'roster.character')
    return result.ok ? { ok: true, data: result.data.counts as { messages: number; memories: number } } : result
  }

  /** 친구 삭제. 먼저 연결을 끊어 만들던 답이 늦게 와도 버린다. */
  async remove(roomId: string): Promise<Result<null>> {
    this.drop(roomId)
    const result = await this.ask({ type: 'roster.remove', id: characterOf(roomId), confirm: 'DELETE' }, 'roster.removed')
    if (!result.ok) {
      // 지우지 못했으면 다시 잇는다. 처음부터 다시 받으므로 센 값을 비운다.
      this.patch(roomId, { conversation: IDLE_CONVERSATION })
      this.hub(roomId)
      return result
    }
    this.settings.forgetRoom(roomId)
    const { [roomId]: _gone, ...rest } = this.store.current.rooms
    this.store.replace('rooms', rest)
    if (this.store.current.activeRoom === roomId) this.store.replace('activeRoom', Object.keys(rest)[0] ?? '')
    await this.sync()
    return { ok: true, data: null }
  }

  /** 대화 새로 시작: 대화와 기억을 지우고 캐릭터는 남긴다. */
  async reset(roomId: string): Promise<Result<null>> {
    const hub = this.hub(roomId)
    if (!hub) return missing()
    const result = await hub.control({ type: 'data.wipe', confirm: 'DELETE_ALL' }, 'data.wiped')
    if (!result.ok) return result
    this.settings.room(roomId, { draft: '', notifiedAt: '', readAt: '' })
    this.patch(roomId, { last: null, sendFailed: false })
    return { ok: true, data: null }
  }

  /** 모두 지우기: 모든 캐릭터의 대화·기억과 사용 기록, 옮기기 백업까지 지운다. */
  async wipeAll(): Promise<Result<null>> {
    const result = await this.ask({ type: 'shared.wipe', confirm: 'DELETE_ALL' }, 'shared.wiped')
    if (!result.ok) return result
    this.settings.update({ rooms: {}, activeRoom: '' })
    for (const id of Object.keys(this.store.current.rooms)) {
      this.patch(id, { last: null, sendFailed: false, pinned: false, muted: false })
    }
    await this.sync()
    this.open(PRIMARY_ROOM)
    return { ok: true, data: null }
  }

  async myName(change?: string): Promise<Result<{ name: string }>> {
    const result = await this.ask(change === undefined ? { type: 'shared.get' }
      : { type: 'shared.update', changes: { my_name: change } }, 'shared.state')
    return result.ok ? { ok: true, data: { name: result.data.my_name as string } } : result
  }

  private drop(roomId: string): void {
    const hub = this.hubs.get(roomId)
    this.hubs.delete(roomId)
    hub?.close()
  }

  private async ask(request: Record<string, unknown>, expected: string): Promise<Result<Record<string, unknown>>> {
    if (!this.roster) return missing()
    try {
      const response = await this.roster.roster(request)
      if (response.type === expected) return { ok: true, data: response }
      return { ok: false, error: { code: 'engine_rejected', detail: String(response.code), retryable: false,
        userMessage: REFUSED[String(response.code)] ?? '요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요.', action: 'none' } }
    } catch {
      return missing()
    }
  }

  private patch(roomId: string, change: Partial<Room>): void {
    const room = this.room(roomId)
    if (room) this.store.update('rooms', { [roomId]: this.dress({ ...room, ...change }) })
  }

  private sink(roomId: string, live: () => boolean): RoomSink {
    const patch = (change: Partial<Room>) => { if (live()) this.patch(roomId, change) }
    return {
      name: () => this.room(roomId)?.name ?? '',
      conversation: () => this.room(roomId)?.conversation ?? blankRoom('').conversation,
      setConversation: (change) => {
        const room = this.room(roomId)
        if (room && live()) this.patch(roomId, { conversation: { ...room.conversation, ...change } })
      },
      setPresence: (presence: Presence | null) => patch({ presence }),
      setLast: (last) => patch({ last }),
      setSendFailed: (sendFailed) => patch({ sendFailed }),
      memoryReady: (ready) => this.store.update('engine', { memoryReady: ready }),
      readAt: () => this.settings.current.rooms[roomId]?.readAt ?? '',
      read: (readAt) => { if (live()) this.settings.room(roomId, { readAt }) },
    }
  }
}

const REFUSED: Record<string, string> = {
  session_active: '통화를 종료한 후 다시 시도해 주세요.',
  roster_full: '친구는 최대 20명까지 추가할 수 있어요.',
  already_added: '이미 추가된 친구예요.',
  invalid_value: '입력한 값을 확인해 주세요.',
}

function newer(a: Room['last'], b: Room['last']): Room['last'] {
  if (!a || !b) return a ?? b
  return Date.parse(a.at) >= Date.parse(b.at) ? a : b
}

function missing(): Promise<{ ok: false; error: AppError }> {
  return Promise.resolve({ ok: false, error: { code: 'engine_unavailable', retryable: true,
    userMessage: '아직 준비 중이에요. 잠시 후 다시 시도해 주세요.', action: 'retry' } })
}
