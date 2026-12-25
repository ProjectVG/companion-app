/**
 * 채팅방(characters.md 7절). 방 번호는 `c:<캐릭터>`이고 단체방(S4)은 `g:<단체방>`이 더해진다.
 * main이 방마다 상태를 갖고, 화면은 명단에 있는 방 번호만 보낼 수 있다.
 */
import { EMPTY_LINES, type CharacterLines } from './lines'
import type { Presence } from './engine-types'
import { NO_PORTRAIT, type Portrait } from './portrait'

/** 감춰 둔 기능(같이 있기·놀러 가기·피드)과 팩(사진·모델)이 붙는 첫 캐릭터. */
export const PRIMARY_CHARACTER = 'liria'

export const roomOf = (characterId: string): string => `c:${characterId}`
export const characterOf = (roomId: string): string => roomId.slice(2)
export const PRIMARY_ROOM = roomOf(PRIMARY_CHARACTER)
export const ROOM_ID = /^c:[a-z0-9-]{1,40}$/

export interface RoomConversation {
  lastSeq: number
  connected: boolean
  typing: boolean
  /** 이 방을 보지 않는 동안 온 캐릭터의 말 수. */
  unread: number
  sessionEpoch: string | null
}

export interface Room {
  id: string
  characterId: string
  name: string
  intro: string
  /** false면 이 캐릭터의 데이터를 열 수 없다. */
  ok: boolean
  lines: CharacterLines
  last: { at: string; text: string } | null
  conversation: RoomConversation
  presence: Presence | null
  pinned: boolean
  /** 방별 알림 끄기. 안 읽음은 그대로 센다. */
  muted: boolean
  /** 가장 최근에 보낸 말이 엔진에 닿지 못했다. */
  sendFailed: boolean
  /** 보일 프로필 이미지의 주소. null이면 색 바탕과 첫 글자. */
  face: string | null
  portrait: Portrait
}

export const IDLE_CONVERSATION: RoomConversation = { lastSeq: 0, connected: false, typing: false, unread: 0, sessionEpoch: null }

export const blankRoom = (characterId: string, name = ''): Room => ({
  id: roomOf(characterId), characterId, name, intro: '', ok: true, lines: EMPTY_LINES, last: null,
  conversation: IDLE_CONVERSATION, presence: null, pinned: false, muted: false, sendFailed: false,
  face: null, portrait: NO_PORTRAIT,
})

/** 첫 캐릭터의 방. 지웠으면 빈 방(연결 안 됨)이다. */
export const primaryRoom = (state: { rooms: Record<string, Room> }): Room =>
  state.rooms[PRIMARY_ROOM] ?? blankRoom(PRIMARY_CHARACTER)

/** 사진이 없는 캐릭터의 색(0은 지금의 파랑, 리리아). ui.css의 data-tone과 맞춘다. */
export function toneOf(characterId: string): number {
  if (characterId === PRIMARY_CHARACTER) return 0
  let hash = 0
  for (const char of characterId) hash = (hash * 31 + char.codePointAt(0)!) >>> 0
  return 1 + (hash % 5)
}

export interface Template {
  id: string
  name: string
  intro: string
  added: boolean
}

export type RoomsRequest =
  /** 마지막에 보던 방으로 기억한다. */
  | { op: 'open'; roomId: string }
  | { op: 'prefs'; roomId: string; pinned?: boolean; muted?: boolean }
  | { op: 'templates' }
  | { op: 'add'; template: string }
  /** 지우기 전에 보여 줄 말과 기억의 수. */
  | { op: 'counts'; roomId: string }
  /** 친구 삭제. */
  | { op: 'remove'; roomId: string }
  /** 대화 새로 시작(대화와 기억을 지운다). */
  | { op: 'reset'; roomId: string }
  | { op: 'folder'; roomId: string }
  /** 화면에만 쓰는 내 이름. */
  | { op: 'me' }
  | { op: 'setMe'; name: string }

export interface RoomsResults {
  open: null
  prefs: null
  templates: Template[]
  add: { roomId: string }
  counts: { messages: number; memories: number }
  remove: null
  reset: null
  folder: null
  me: { name: string }
  setMe: { name: string }
}

export const MY_NAME_MAX = 30
